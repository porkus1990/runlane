import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  realpathSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { databasePathIn } from '@runlane/db';
import { isDatabaseInUse, moveInventory } from '@runlane/db/backup';
import { lockServer } from '@runlane/db/server-lock';
import { createBackup } from './create.ts';
import { DATA_FOLDERS, KEY_FILE } from './files.ts';
import { restoreBackup } from './restore.ts';

/** Verify a cold copy without loading any plugin, executor, scheduler or HTTP server. */
async function inventory(root: string) {
  const files = new Map<string, string>();
  async function visit(name: string, base: string) {
    for (const entry of readdirSync(join(root, name), { withFileTypes: true })) {
      const path = join(name, entry.name);
      const full = join(root, path);
      if (entry.isDirectory()) await visit(path, base);
      else if (entry.isFile()) {
        const hash = createHash('sha256');
        for await (const part of createReadStream(full)) hash.update(part);
        files.set(path, hash.digest('hex'));
      } else if (entry.isSymbolicLink()) {
        const link = readlinkSync(full);
        const rel = relative(base, resolve(name, link));
        const physical = relative(realpathSync(join(root, base)), realpathSync(full));
        const outside = (path: string) =>
          path === '..' || path.startsWith('..' + sep) || isAbsolute(path);
        if (isAbsolute(link) || outside(rel) || outside(physical))
          throw new Error('Verknüpfung außerhalb des Sicherungsbereichs.');
        files.set(path, 'link-' + link);
      } else throw new Error('Unbekannter Dateityp im Datenordner.');
    }
  }
  for (const name of DATA_FOLDERS) {
    const info = lstatSync(join(root, name), { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isDirectory()) throw new Error('Datenordner darf keine Verknüpfung sein.');
    await visit(name, name);
  }
  return files;
}

export async function rehearseTransfer(dataDir: string, backupDir: string, envKey: string | null) {
  const db = databasePathIn(dataDir);
  if (!existsSync(db) || !lstatSync(db).isFile())
    throw new Error('Datenbank fehlt oder ist verknüpft.');
  for (const folder of DATA_FOLDERS) {
    const inside = relative(resolve(dataDir, folder), resolve(backupDir));
    if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith('..' + sep))
      throw new Error('Ziel liegt im Sicherungsbereich.');
  }
  const unlock = lockServer(dataDir);
  try {
    if (isDatabaseInUse(db)) throw new Error('Server zuerst stoppen.');
    const before = moveInventory(db);
    if (before.active || !before.paused)
      throw new Error('Automatik pausieren und laufende Aufträge abschließen.');
    const files = await inventory(dataDir);
    const start = performance.now();
    const snapshot = await createBackup({ dataDir, backupDir, kind: 'manual' });
    const scratch = mkdtempSync(join(tmpdir(), 'runlane-restore-'));
    try {
      const restore = restoreBackup({
        source: snapshot.path,
        dataDir: scratch,
        envKey,
        requireKey: true,
        verificationKeyFile: join(dataDir, KEY_FILE),
      });
      const after = moveInventory(databasePathIn(scratch));
      const restoredFiles = await inventory(scratch);
      if (
        JSON.stringify(before) !== JSON.stringify(after) ||
        files.size !== restoredFiles.size ||
        [...files].some(([name, hash]) => restoredFiles.get(name) !== hash)
      )
        throw new Error('Überprüfung der Kopie fehlgeschlagen.');
      return {
        snapshot: snapshot.path,
        inventory: after,
        verifiedFiles: files.size,
        key: restore.keyStatus,
        elapsedMs: Math.round(performance.now() - start),
      };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  } finally {
    unlock();
  }
}
