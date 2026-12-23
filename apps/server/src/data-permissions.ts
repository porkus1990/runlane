/**
 * The database holds everything, so its files are for the owner of the process only. The data
 * folder is the operator's to set up: it is reported, never changed.
 */
import { chmodSync, lstatSync } from 'node:fs';

interface Log {
  warn(message: string): void;
}

export function secureDatabaseFiles(
  file: string,
  dataDir: string,
  log: Log,
  uid: number | undefined = process.getuid?.(),
): void {
  // No POSIX permissions (Windows).
  if (uid === undefined) return;
  for (const path of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat?.isFile() || (stat.mode & 0o077) === 0) continue;
      if (stat.uid !== uid) {
        log.warn(
          'Die Datenbankdatei ist für andere lesbar und gehört einem anderen Benutzer. Bitte auf 0600 setzen.',
        );
        continue;
      }
      chmodSync(path, 0o600);
    } catch {
      log.warn('Die Rechte der Datenbankdatei konnten nicht auf 0600 gesetzt werden.');
    }
  }
  const dir = lstatSync(dataDir, { throwIfNoEntry: false });
  if (dir && dir.mode & 0o077) {
    log.warn('Der Datenordner ist für andere zugänglich. Empfohlen sind die Rechte 0700.');
  }
}
