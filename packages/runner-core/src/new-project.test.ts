import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { localMcpConfig } from './mcp.ts';
import {
  followUp,
  loadHooks,
  NEW_PROJECT_KEY,
  newProjectOf,
  projectPath,
  type NewProjectMarker,
} from './new-project.ts';

const marker: NewProjectMarker = {
  name: 'app',
  repo_url: 'https://github.com/me/app',
  path: null,
  empty: true,
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wb-hooks-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('new project on the runner', () => {
  test('refuses names and addresses that could be read as something else', () => {
    const of = (patch: object) => newProjectOf({ [NEW_PROJECT_KEY]: { ...marker, ...patch } });
    expect(of({})).toEqual(marker);
    for (const name of ['a b', '$(id)', '-rf', '../x', 'a;b', 'x.git']) {
      expect(of({ name }), name).toBeUndefined();
    }
    expect(of({ repo_url: 'https://x/$(id)' })).toBeUndefined();
    expect(localMcpConfig({ [NEW_PROJECT_KEY]: marker, mcpServers: {} }, 'http://x')).toEqual({
      mcpServers: {},
    });
  });

  test('keeps the project below projects_root', () => {
    const root = join(dir, 'root');
    mkdirSync(root);
    symlinkSync(dir, join(root, 'out'));
    expect(projectPath(root, marker)).toBe(join(root, 'app'));
    expect(projectPath(root, { ...marker, path: 'x/app' })).toBe(join(root, 'x', 'app'));
    for (const path of ['../app', '/etc/app', 'out/app', '.', 'a;b']) {
      expect(projectPath(root, { ...marker, path }), path).toBeNull();
    }
  });

  test('reads hooks from the local file and rejects placeholders as program', () => {
    const file = join(dir, 'hooks.json');
    expect(loadHooks(file)).toEqual({ hooks: [] });
    writeFileSync(file, JSON.stringify({ hooks: [{ name: 'x', command: ['{name}'] }] }));
    expect(loadHooks(file).error).toContain('ungültig');
  });

  test('fills every placeholder into one argument without a shell', async () => {
    const out = join(dir, 'out');
    const logs: string[] = [];
    const problems = await followUp({
      marker,
      workspace: {
        workdir: dir,
        branch: 'main',
        mirror: dir,
        remoteUrl: dir,
        defaultBranch: 'main',
      },
      token: undefined,
      config: {
        hooks: [
          { name: 'touch', command: ['touch', `${out}-{name};$(id)`] },
          { name: 'needs-path', command: ['true', '{path}'] },
          { name: 'fails', command: ['false'] },
        ],
      },
      log: (message) => logs.push(message),
      signal: new AbortController().signal,
    });
    expect(existsSync(`${out}-app;$(id)`)).toBe(true);
    expect(problems).toHaveLength(2);
    expect(logs).toContain('Hook „touch“ ausgeführt.');
  });
});
