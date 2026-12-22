/** `werkbank backup` and `werkbank restore` (`pnpm backup`, `pnpm restore`). */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lockServer } from '@werkbank/db/server-lock';
import { loadConfig } from '../config.ts';
import { createBackup } from './create.ts';
import { KEY_FILE, listBackups } from './files.ts';
import { restoreBackup, type KeyStatus } from './restore.ts';

const BACKUP_USAGE = 'Verwendung: backup [--with-key] [--out <Ordner>]';
const RESTORE_USAGE = 'Verwendung: restore <Name oder Ordner der Sicherung>';

const KEY_MESSAGES: Record<KeyStatus, string> = {
  no_secrets: 'Die Sicherung enthält keine Geheimnisse, ein Schlüssel wird nicht gebraucht.',
  ok: 'Der Tresor-Schlüssel passt zu allen Geheimnissen.',
  missing:
    'ACHTUNG: Es ist kein Tresor-Schlüssel da. Vor dem Start die gesicherte master.key in den ' +
    'Daten-Ordner legen oder WERKBANK_MASTER_KEY setzen.',
  wrong:
    'ACHTUNG: Der vorhandene Tresor-Schlüssel passt nicht zu dieser Sicherung. Den Schlüssel vom ' +
    'Stand der Sicherung einsetzen (vor einem „secrets rotate“ war es ein anderer), sonst sind die ' +
    'gespeicherten Zugänge unbrauchbar.',
};

/** Returns the exit code. */
export async function backupCommand(
  command: 'backup' | 'restore',
  args: string[],
  env: Record<string, string | undefined>,
): Promise<number> {
  try {
    const config = loadConfig(env);
    if (command === 'restore') {
      const unlock = lockServer(config.dataDir);
      try {
        return restore(
          args.filter((a) => a !== '--require-key'),
          config,
          args.includes('--require-key'),
        );
      } finally {
        unlock();
      }
    }

    let withKey = false;
    let backupDir = config.backupDir;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--with-key') withKey = true;
      else if (args[i] === '--out' && args[i + 1]) backupDir = resolve(args[++i]!);
      else {
        console.error(BACKUP_USAGE);
        return 1;
      }
    }
    if (withKey && config.masterKey) {
      console.error(
        'Der Schlüssel kommt aus WERKBANK_MASTER_KEY und wird nicht auf die Platte geschrieben. ' +
          'Ohne --with-key sichern und den Wert getrennt aufbewahren.',
      );
      return 1;
    }
    const { path } = await createBackup({
      dataDir: config.dataDir,
      backupDir,
      kind: 'manual',
      withKey,
    });
    console.log(`Sicherung erstellt: ${path}`);
    console.log('Enthalten: Datenbank, attachments, plugins. Nicht enthalten: repos, worktrees.');
    if (withKey) {
      console.log(
        'ACHTUNG: master.key ist ENTHALTEN. Wer diese Sicherung liest, kann alle gespeicherten ' +
          'Zugänge entschlüsseln.',
      );
    } else if (config.masterKey) {
      console.log(
        'Der Tresor-Schlüssel (WERKBANK_MASTER_KEY) ist NICHT enthalten. Getrennt aufbewahren.',
      );
    } else if (existsSync(join(config.dataDir, KEY_FILE))) {
      console.log(
        `master.key ist NICHT enthalten. ${join(config.dataDir, KEY_FILE)} getrennt sichern – ohne ` +
          'sie sind die gespeicherten Zugänge verloren.',
      );
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Fehlgeschlagen.');
    return 1;
  }
}

function restore(
  args: string[],
  config: ReturnType<typeof loadConfig>,
  requireKey: boolean,
): number {
  const [wanted] = args;
  if (args.length !== 1 || !wanted || wanted.startsWith('--')) {
    console.error(RESTORE_USAGE);
    const backups = listBackups(config.backupDir);
    if (backups.length > 0) {
      console.error(`Vorhandene Sicherungen in ${config.backupDir}:`);
      for (const { name } of backups) console.error(`  ${name}`);
    }
    return 1;
  }
  const named = join(config.backupDir, wanted);
  const source = existsSync(named) ? named : resolve(wanted);
  const result = restoreBackup({
    source,
    requireKey,
    dataDir: config.dataDir,
    envKey: config.masterKey,
  });
  console.log(`Wiederhergestellt aus ${source}.`);
  if (result.previous) console.log(`Die bisherigen Daten liegen in ${result.previous}.`);
  if (result.keyRestored) console.log('master.key wurde aus der Sicherung übernommen.');
  console.log(KEY_MESSAGES[result.keyStatus]);
  return 0;
}
