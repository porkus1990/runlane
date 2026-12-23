/**
 * Name of the database inside a data folder. Installations from before the rename have
 * `werkbank.db`; it is kept and used as it is (HR-2). A folder without a database gets `runlane.db`.
 * Both files in one folder is a mistake that is reported instead of picking one silently.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const DATABASE_FILE = 'runlane.db';
export const LEGACY_DATABASE_FILE = 'werkbank.db';

export function databaseNameIn(dir: string): string {
  const current = existsSync(join(dir, DATABASE_FILE));
  const legacy = existsSync(join(dir, LEGACY_DATABASE_FILE));
  if (current && legacy) {
    throw new Error(
      `In ${dir} liegen ${DATABASE_FILE} und ${LEGACY_DATABASE_FILE}. Bitte die nicht benötigte Datei entfernen oder wegsichern.`,
    );
  }
  return legacy ? LEGACY_DATABASE_FILE : DATABASE_FILE;
}

export const databasePathIn = (dir: string): string => join(dir, databaseNameIn(dir));
