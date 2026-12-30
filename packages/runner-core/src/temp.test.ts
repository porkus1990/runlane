import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRunTemp, removeRunTemp, removeStaleTemp, tempEnv } from './temp.ts';

let data: string;
beforeEach(() => {
  data = mkdtempSync(join(tmpdir(), 'rl-temp-'));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

/** Like a test database an agent forgot: detached from the process that started it. */
function leftOver(dir: string) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: { PATH: process.env.PATH, ...tempEnv(dir) },
    detached: true,
    stdio: 'ignore',
  });
  const ended = new Promise<string | null>((done) =>
    child.on('exit', (_c, signal) => done(signal)),
  );
  return { child, ended };
}

test.runIf(process.platform === 'linux')(
  'the folder of a run goes with the processes started in it, other runs stay',
  async () => {
    const mine = await createRunTemp(data, 'one');
    const other = await createRunTemp(data, 'two');
    writeFileSync(join(mine, 'big.dill'), 'x');
    const a = leftOver(mine);
    const b = leftOver(other);
    try {
      await new Promise((done) => setTimeout(done, 200));
      await removeRunTemp(data, 'one');
      expect(await a.ended).toBe('SIGKILL');
      expect(existsSync(mine)).toBe(false);
      expect(b.child.exitCode).toBeNull();
      expect(b.child.signalCode).toBeNull();
      expect(existsSync(other)).toBe(true);
    } finally {
      a.child.kill('SIGKILL');
      b.child.kill('SIGKILL');
    }
  },
);

test('folders of runs that are over are removed, the active one stays', async () => {
  const old = await createRunTemp(data, 'old');
  const active = await createRunTemp(data, 'active');
  await removeStaleTemp(data, (id) => id === 'active');
  expect(existsSync(old)).toBe(false);
  expect(existsSync(active)).toBe(true);
});

test('nothing to remove is fine', async () => {
  await removeRunTemp(data, 'never');
  await removeStaleTemp(join(data, 'none'), () => false);
});

test('a write-protected folder goes too, and a failure does not keep the others', async () => {
  const locked = await createRunTemp(data, 'a');
  mkdirSync(join(locked, 'cache'));
  writeFileSync(join(locked, 'cache', 'file'), 'x');
  chmodSync(join(locked, 'cache'), 0o500);
  const next = await createRunTemp(data, 'b');
  await removeStaleTemp(data, () => false);
  expect(existsSync(locked)).toBe(false);
  expect(existsSync(next)).toBe(false);
});
