import { join } from 'node:path';
import { openDatabase } from '@werkbank/db';
import { loadConfig } from '../config.ts';
import { rotateSecrets } from './rotate.ts';

/** `serve` has its own entry; this handles `secrets <subcommand>`. Returns the exit code. */
export function secretsCommand(args: string[], env: Record<string, string | undefined>): number {
  if (args[0] !== 'rotate') {
    console.error('Verwendung: secrets rotate');
    return 1;
  }
  const config = loadConfig(env);
  const db = openDatabase(join(config.dataDir, 'werkbank.db'));
  try {
    const { version, count } = rotateSecrets({
      db,
      dataDir: config.dataDir,
      envKey: config.masterKey,
      newEnvKey: env['WERKBANK_MASTER_KEY_NEW'] || null,
    });
    console.log(`${count} Geheimnisse neu verschlüsselt (Schlüsselversion ${version}).`);
    console.log(
      config.masterKey
        ? 'Jetzt WERKBANK_MASTER_KEY auf den neuen Wert setzen und den Server neu starten.'
        : 'Die neue master.key sichern und den Server neu starten.',
    );
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Rotation fehlgeschlagen.');
    return 1;
  } finally {
    db.$client.close();
  }
}
