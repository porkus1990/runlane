/**
 * Data-protection lifecycle of a team member (HD-2a): export of everything personal about the
 * member, and removal or anonymisation of the account.
 *
 * History (comments, card events, audit entries, assignments) stays, but points to a fixed
 * placeholder: `user:deleted` when the account is removed, the unchanged (now meaningless) id
 * when it is anonymised. Name, email and OIDC subject are gone from every table in both modes.
 */
import type { AppContext } from '../context.ts';
import { randomToken } from '../auth/tokens.ts';
import { hashPassword } from '../auth/password.ts';

export const DELETED_USER = 'user:deleted';
export const DELETED_NAME = 'Gelöschter Nutzer';

export type RemoveMode = 'remove' | 'anonymize';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  created_at: string;
  must_change_password: number;
  deleted_at: string | null;
  passkeys: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces every occurrence of the given strings (case-insensitive) in a JSON text. */
function scrub(text: string, pairs: [needle: string, replacement: string][]): string {
  let out = text;
  for (const [needle, replacement] of pairs) {
    if (needle) out = out.replace(new RegExp(escapeRegExp(needle), 'gi'), () => replacement);
  }
  return out;
}

/** Strings that identify the person in free-form JSON columns. */
function identifiers(user: UserRow, subject: string | null): string[] {
  return [user.email, subject ?? ''].filter((value) => value.length > 0);
}

export function activeOwnerCount(ctx: AppContext): number {
  const row = ctx.db.$client
    .prepare("SELECT count(*) AS n FROM users WHERE role = 'owner' AND deleted_at IS NULL")
    .get() as { n: number };
  return row.n;
}

/** All personal data of one member as plain JSON. Secrets (hashes, tokens) are never included. */
export function exportMember(ctx: AppContext, id: string): Record<string, unknown> | null {
  const db = ctx.db.$client;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  if (!user) return null;
  const actor = `user:${id}`;
  const rows = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args);
  const identity = db
    .prepare('SELECT issuer, subject, disabled, created_at FROM identities WHERE user_id = ?')
    .get(id) as { issuer: string | null; subject: string | null; disabled: number } | undefined;
  const clean = (value: unknown) => JSON.parse(ctx.redactor.redact(JSON.stringify(value)));
  return {
    exported_at: new Date().toISOString(),
    account: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      created_at: user.created_at,
      deleted_at: user.deleted_at,
      must_change_password: !!user.must_change_password,
      passkeys: (JSON.parse(user.passkeys) as unknown[]).length,
    },
    identity: identity ? { ...identity, disabled: !!identity.disabled } : null,
    memberships: rows(
      'SELECT m.project_id, p.slug AS project_slug, m.role, m.created_at FROM memberships m LEFT JOIN projects p ON p.id = m.project_id WHERE m.user_id = ? ORDER BY m.created_at',
      id,
    ),
    sessions: rows(
      'SELECT id, created_at, expires_at FROM sessions WHERE user_id = ? ORDER BY created_at',
      id,
    ),
    password_resets: rows(
      'SELECT id, created_at, expires_at, used_at FROM password_resets WHERE user_id = ?',
      id,
    ),
    notification_preferences: ctx.repos.notificationPrefs.findByUser(id)
      ? (({ scope, events }) => ({ scope, events }))(ctx.repos.notificationPrefs.findByUser(id)!)
      : null,
    // The address and keys of a device are credentials of the push service and stay out.
    push_devices: ctx.repos.pushDevices
      .listByUser(id)
      .map(({ label, created_at }) => ({ label, created_at })),
    assigned_cards: rows(
      'SELECT c.id, c.number, c.title, p.slug AS project_slug FROM cards c LEFT JOIN projects p ON p.id = c.project_id WHERE c.assignee = ? ORDER BY c.created_at',
      actor,
    ),
    comments: rows(
      'SELECT id, card_id, kind, body, code, params, created_at FROM card_comments WHERE author = ? ORDER BY created_at',
      actor,
    ).map((row) => {
      const r = row as { params: string | null };
      return { ...r, params: r.params ? (JSON.parse(r.params) as unknown) : null };
    }),
    card_events: rows(
      'SELECT id, card_id, type, created_at FROM card_events WHERE actor = ? ORDER BY created_at',
      actor,
    ),
    run_hints: rows(
      'SELECT id, run_id, body, mode, state, created_at FROM run_messages WHERE author = ? ORDER BY created_at, rowid',
      actor,
    ),
    approvals_decided: rows(
      'SELECT id, run_id, card_id, decided_at FROM approvals WHERE decided_by = ? ORDER BY decided_at',
      actor,
    ),
    audit_entries: clean(
      rows(
        'SELECT id, created_at, action, target, details FROM audit_log WHERE actor = ? ORDER BY created_at, id',
        actor,
      ).map((row) => {
        const r = row as { details: string };
        return { ...r, details: JSON.parse(r.details) };
      }),
    ),
  };
}

/**
 * Removes or anonymises a member. Returns the ids of the revoked sessions so that open
 * connections can be closed. Hashing happens before the transaction (it is asynchronous).
 */
export async function removeMember(
  ctx: AppContext,
  id: string,
  mode: RemoveMode,
): Promise<{ sessions: string[] }> {
  const db = ctx.db.$client;
  const unusable = mode === 'anonymize' ? await hashPassword(randomToken()) : '';
  return db.transaction(() => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
    const identity = db.prepare('SELECT subject FROM identities WHERE user_id = ?').get(id) as
      { subject: string | null } | undefined;
    const needles = identifiers(user, identity?.subject ?? null);
    const placeholder = mode === 'remove' ? DELETED_USER : '[removed]';
    // The id is only a trace when the account is removed; an anonymised account keeps it.
    const pairs: [string, string][] = [
      ...(mode === 'remove'
        ? [[`user:${id}`, DELETED_USER] as [string, string], [id, 'deleted'] as [string, string]]
        : []),
      ...needles.map((needle): [string, string] => [needle, placeholder]),
    ];
    const searched = [...needles, ...(mode === 'remove' ? [id] : [])];
    const actor = `user:${id}`;
    const sessions = (
      db.prepare('SELECT id FROM sessions WHERE user_id = ?').all(id) as { id: string }[]
    ).map((s) => s.id);

    // Free-form JSON columns that may name the person (failed logins, imports, notes).
    const jsonColumns: [table: string, column: string][] = [
      ['audit_log', 'details'],
      ['card_events', 'payload'],
      // Parameters of Runlane's own comments, and the German words written from them.
      ['card_comments', 'params'],
      ['card_comments', 'body'],
    ];
    for (const [table, column] of jsonColumns) {
      for (const needle of searched) {
        // Comment texts people wrote stay as they are; only Runlane's own are rewritten.
        const own = table === 'card_comments' ? ' AND code IS NOT NULL' : '';
        const rows = db
          .prepare(
            `SELECT id, ${column} AS value FROM ${table} WHERE ${column} LIKE ? ESCAPE '\\'${own}`,
          )
          .all(`%${needle.replace(/[\\%_]/g, '\\$&')}%`) as { id: string; value: string }[];
        for (const row of rows) {
          db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(
            scrub(row.value, pairs),
            row.id,
          );
        }
      }
    }
    // Audit rows that name the person as the actor of a failed login carry the raw email.
    for (const needle of needles) {
      db.prepare(
        "UPDATE audit_log SET actor = ? WHERE lower(actor) = lower(?) AND actor NOT LIKE 'user:%'",
      ).run(placeholder, needle);
      db.prepare(
        "UPDATE audit_log SET target = ? WHERE lower(target) = lower(?) AND target NOT LIKE 'user:%'",
      ).run(placeholder, needle);
    }

    // Waiting push messages go in both modes; devices and choices cascade only on removal.
    ctx.repos.notificationDeliveries.deleteForUser(id);
    if (mode === 'remove') {
      // Same placeholder everywhere, so the history still reads "someone removed".
      db.prepare('UPDATE audit_log SET actor = ? WHERE actor = ?').run(DELETED_USER, actor);
      db.prepare('UPDATE audit_log SET target = ? WHERE target = ?').run(DELETED_USER, id);
      db.prepare('UPDATE card_events SET actor = ? WHERE actor = ?').run(DELETED_USER, actor);
      db.prepare('UPDATE card_comments SET author = ? WHERE author = ?').run(DELETED_USER, actor);
      db.prepare('UPDATE run_messages SET author = ? WHERE author = ?').run(DELETED_USER, actor);
      db.prepare('UPDATE cards SET assignee = ? WHERE assignee = ?').run(DELETED_USER, actor);
      db.prepare('UPDATE approvals SET decided_by = ? WHERE decided_by = ?').run(
        DELETED_USER,
        actor,
      );
      // Memberships, identity, sessions and reset links go with the row (foreign keys cascade).
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    } else {
      db.prepare('DELETE FROM push_devices WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM notification_prefs WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM memberships WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM identities WHERE user_id = ?').run(id);
      db.prepare(
        `UPDATE users SET name = ?, email = ?, password_hash = ?, must_change_password = 0,
           passkeys = '[]', deleted_at = ?, updated_at = ? WHERE id = ?`,
      ).run(
        DELETED_NAME,
        `deleted-${id.toLowerCase()}@invalid.invalid`,
        unusable,
        new Date().toISOString(),
        new Date().toISOString(),
        id,
      );
    }
    return { sessions };
  })();
}
