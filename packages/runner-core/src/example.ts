import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './process.ts';

/** Fixed, local diagnostic. Never read project code, user Git config, hooks or credentials. */
export async function localExample(dataDir: string): Promise<'ok' | 'git' | 'failed'> {
  const cwd = await mkdtemp(join(dataDir, 'example-'));
  try {
    const env = {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(cwd, 'empty-config'),
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: '',
    };
    const git = (...args: string[]) => exec('git', args, { cwd, env, timeoutMs: 3000 });
    if ((await git('init', '--quiet', '--template=', '.')).code !== 0) return 'git';
    await writeFile(join(cwd, 'example.txt'), 'Runlane\n');
    if ((await git('add', '--', 'example.txt')).code !== 0) return 'failed';
    const result = await git('show', ':example.txt');
    return result.code === 0 && result.stdout === 'Runlane\n' ? 'ok' : 'failed';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'git' : 'failed';
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
}
