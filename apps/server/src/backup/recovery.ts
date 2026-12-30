/** Offline restore barrier. No web hooks, timers, runners or plugins before acknowledgement. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  createRepositories,
  databasePathIn,
  openDatabase,
  type DatabaseHandle,
  type Repositories,
} from '@runlane/db';
import { lockServer } from '@runlane/db/server-lock';
import { z } from 'zod';
import { openKeySource } from '../vault/keys.ts';
import { unseal } from '../vault/vault.ts';
import { cliOut, cliErr } from '../cli-output.ts';

const marker = 'restore.reconciliation.v1';
export function fenceRestore(repos: Repositories, later: string[]) {
  repos.settings.setValue(marker, { restore: randomUUID(), later });
}
export function assertRecoveryComplete(repos: Repositories) {
  if (repos.settings.findByKey(marker))
    throw new Error(
      'Wiederherstellung gesperrt. Vor dem Start recovery inspect und recovery confirm ausführen.',
    );
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ref = z
  .string()
  .trim()
  .min(6)
  .max(120)
  .regex(/^[A-Za-z0-9._/-]+$/);
const approval = z.strictObject({
  restore: z.uuid(),
  inventory: z.string(),
  checked_through: ref,
  items: z.array(
    z.strictObject({
      id: z.string(),
      outcome: z.enum(['confirmed', 'withhold', 'not_sent']),
      reference: ref,
    }),
  ),
});

// Enumerate *identities*, never messages, token values, URLs or request payloads.
// checked_through is the operator's separate evidence for the gap AFTER the snapshot.
export function recoveryReport(db: DatabaseHandle) {
  const repos = createRepositories(db);
  const { restore, later } = z
    .object({ restore: z.uuid(), later: z.array(z.string()) })
    .parse(repos.settings.findByKey(marker)?.value);
  const rows = db.$client
    .prepare(
      `
   SELECT 'notification:'||id id,updated_at stamp FROM notification_deliveries WHERE status='pending'
   UNION ALL SELECT 'sync:'||id,updated_at FROM sync_outbox WHERE state='pending'
   UNION ALL SELECT 'operation:'||id,updated_at FROM work_operations
    WHERE state IN ('pending','reconcile','submitted','uncertain','sending')
   UNION ALL SELECT 'flow:'||id,updated_at FROM settings WHERE key LIKE 'flow.send.%' AND json_extract(value,'$')='pending'
   UNION ALL SELECT 'external:'||e.id,e.updated_at FROM card_events e WHERE e.type='external_started'
     AND NOT EXISTS (SELECT 1 FROM card_events f WHERE f.card_id=e.card_id
       AND f.type IN ('external_confirmed','external_resolved') AND json_extract(f.payload,'$.operation_id')=e.id)
   UNION ALL SELECT 'run:'||id,updated_at FROM runs WHERE status NOT IN ('succeeded','cancelled','failed','timed_out')
   ORDER BY 1
 `,
    )
    .all() as { id: string; stamp: string }[];
  return {
    restore,
    inventory: digest([restore, rows, later]),
    checked_through: '',
    items: [...new Set([...rows.map((r) => r.id), ...later])].map((id) => ({
      id,
      outcome: '',
      reference: '',
    })),
  };
}

export function confirmRecovery(
  db: DatabaseHandle,
  config: { dataDir: string; masterKey: string | null },
  input: unknown,
) {
  const checked = approval.parse(input);
  const repos = createRepositories(db);
  db.transaction(
    () => {
      const expected = recoveryReport(db);
      if (
        expected.restore !== checked.restore ||
        expected.inventory !== checked.inventory ||
        expected.items.length !== checked.items.length ||
        expected.items.some((item, i) => item.id !== checked.items[i]?.id)
      )
        throw new Error('Abgleich ist veraltet oder unvollständig.');
      const latest = new Set(
        z.object({ later: z.array(z.string()) }).parse(repos.settings.findByKey(marker)?.value)
          .later,
      );
      if (checked.items.some((i) => latest.has(i.id) && i.outcome === 'not_sent'))
        throw new Error('Spätere Belege verhindern eine erneute Zustellung.');
      const secrets = repos.secrets.list();
      if (secrets.length) {
        const keys = openKeySource({
          envKey: config.masterKey,
          dataDir: config.dataDir,
          hasSecrets: true,
          warn: () => {},
        }).keys();
        if (
          !secrets.every((secret) =>
            keys.some(({ key }) => {
              try {
                unseal(secret, key);
                return true;
              } catch {
                return false;
              }
            }),
          )
        )
          throw new Error('Der Tresorschlüssel passt nicht.');
      }
      for (const item of checked.items) {
        const [kind, id] = item.id.split(':');
        if (!id) throw new Error('Ungültiger Beleg.');
        // Only an individually verified non-delivery can free an outbox retry.
        // Unknown execution and merge receipts stay fenced behind their original checks.
        if (item.outcome !== 'not_sent') {
          if (kind === 'notification')
            db.$client
              .prepare(
                'UPDATE notification_deliveries SET status=?, next_attempt_at=NULL WHERE id=?',
              )
              .run(item.outcome === 'confirmed' ? 'sent' : 'dead', id);
          if (kind === 'sync')
            db.$client.prepare("UPDATE sync_outbox SET state='dead' WHERE id=?").run(id);
          if (kind === 'operation') repos.automation.operations.update(id, { state: 'reconcile' });
          if (kind === 'run') {
            db.$client
              .prepare(
                "UPDATE runs SET status='cancelled',finished_at=?,exit_reason='restore.reconciled' WHERE id=?",
              )
              .run(new Date().toISOString(), id);
            db.$client.prepare('DELETE FROM jobs WHERE run_id=?').run(id);
          }
        }
        repos.auditLog.create({
          actor: 'system',
          action: 'backup.effect_checked',
          target: id,
          details: {
            kind,
            outcome: item.outcome,
            evidence: digest(item.reference),
            restore: expected.restore,
          },
        });
      }
      repos.auditLog.create({
        actor: 'system',
        action: 'backup.reconciled',
        details: {
          restore: expected.restore,
          inventory: expected.inventory,
          evidence: digest(checked.checked_through),
          count: checked.items.length,
        },
      });
      repos.settings.delete(repos.settings.findByKey(marker)!.id);
    },
    { behavior: 'immediate' },
  );
}

export function recoveryCommand(
  args: string[],
  config: { dataDir: string; masterKey: string | null },
) {
  const path = databasePathIn(config.dataDir);
  if (!existsSync(path)) {
    cliErr('Keine Datenbank.');
    return 1;
  }
  const unlock = lockServer(config.dataDir);
  try {
    const db = openDatabase(path);
    try {
      if (args.length === 1 && args[0] === 'inspect')
        cliOut(JSON.stringify(recoveryReport(db), null, 2));
      else if (args.length === 2 && args[0] === 'confirm' && args[1]) {
        confirmRecovery(db, config, JSON.parse(readFileSync(args[1], 'utf8')));
        cliOut('Abgleich vermerkt. Pausierte Projekte bleiben pausiert.');
      } else throw new Error('Ungültige Parameter.');
      return 0;
    } finally {
      db.$client.close();
    }
  } catch {
    cliErr(
      'Kein gültiger Abgleich. Wiederherstellung, Belege und Tresorschlüssel prüfen. Verwendung: recovery inspect | recovery confirm <Datei>',
    );
    return 1;
  } finally {
    unlock();
  }
}
