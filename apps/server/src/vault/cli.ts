import { cliErr, cliOut } from '../cli-output.ts';
import { databasePathIn, openDatabase } from '@runlane/db';
import { loadConfig } from '../config.ts';
import { readSecretEnv } from '../env.ts';
import { rotateSecrets } from './rotate.ts';

/** `serve` has its own entry; this handles `secrets <subcommand>`. Returns the exit code. */
export function secretsCommand(args: string[], env: Record<string, string | undefined>): number {
  if (args[0] !== 'rotate') {
    cliErr('Verwendung: secrets rotate');
    return 1;
  }
  const config = loadConfig(env);
  const db = openDatabase(databasePathIn(config.dataDir));
  try {
    const { version, count } = rotateSecrets({
      db,
      dataDir: config.dataDir,
      envKey: config.masterKey,
      newEnvKey: readSecretEnv(env, 'MASTER_KEY_NEW') || null,
    });
    cliOut(`${count} Geheimnisse neu verschlüsselt (Schlüsselversion ${version}).`);
    cliOut(
      config.masterKey
        ? 'Jetzt RUNLANE_MASTER_KEY auf den neuen Wert setzen und den Server neu starten.'
        : 'Die neue master.key sichern und den Server neu starten.',
    );
    return 0;
  } catch (error) {
    cliErr(error instanceof Error ? error.message : 'Rotation fehlgeschlagen.');
    return 1;
  } finally {
    db.$client.close();
  }
}
