/** Whether a folder on this machine can be used as a local repository (embedded runner only). */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';

/** The only answers: nothing else about the machine's folders is told. */
export type PathWarning = 'path_missing' | 'not_a_repo';

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

export async function localPathWarning(path: string): Promise<PathWarning | null> {
  const folder = await stat(path).catch(() => null);
  if (!folder?.isDirectory()) return 'path_missing';
  // A working copy, or a bare repository.
  if (await exists(join(path, '.git'))) return null;
  if ((await exists(join(path, 'HEAD'))) && (await exists(join(path, 'objects')))) return null;
  return 'not_a_repo';
}
