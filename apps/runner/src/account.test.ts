/**
 * The separate runner account is checked on every start. The file system, the account and
 * `whoami` are faked, so that each single violation can be shown to refuse the start.
 */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { assertPrivatePath, below, runnerAccount } from './account.ts';

interface Node {
  uid?: number;
  mode?: number;
  dir?: boolean;
  content?: string;
  /** Access bits (R_OK, W_OK, X_OK) the account has. */
  access?: number;
  /** Error code of `readdir` and `open`. */
  error?: string;
}

const fake = vi.hoisted(() => ({
  active: false,
  files: {} as Record<string, unknown>,
  user: { uid: 1000, gid: 1000, homedir: '/srv/runner', username: 'runner' },
  whoami: {} as Record<string, string>,
}));

const fail = (code: string) => Object.assign(new Error(code), { code });

vi.mock('node:os', async (original) => {
  const actual = await original<typeof import('node:os')>();
  const userInfo = () => (fake.active ? fake.user : actual.userInfo());
  return { ...actual, userInfo, default: { ...actual, userInfo } };
});

vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  const execFileSync = (_file: string, args: string[]) => fake.whoami[args[0]!] ?? '';
  return { ...actual, execFileSync, default: { ...actual, execFileSync } };
});

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>();
  const node = (path: string) => (fake.files as Record<string, Node>)[path];
  const need = (path: string) => {
    const found = node(path);
    if (!found) throw fail('ENOENT');
    return found;
  };
  const faked = {
    lstatSync: (path: string) => {
      const found = need(path);
      return {
        uid: found.uid ?? 0,
        mode: found.mode ?? 0o755,
        isFile: () => !found.dir,
        isDirectory: () => !!found.dir,
      };
    },
    readFileSync: (path: string) => need(path).content ?? '',
    realpathSync: (path: string) => need(path).content || path,
    accessSync: (path: string, mode: number) => {
      if (!((node(path)?.access ?? 0) & mode)) throw fail('EACCES');
    },
    readdirSync: (path: string) => {
      const found = need(path);
      if (found.error) throw fail(found.error);
      return (found.content ?? '').split(',');
    },
    openSync: (path: string) => {
      const found = need(path);
      if (found.error) throw fail(found.error);
      return 7;
    },
    closeSync: () => undefined,
  };
  const wrapped = Object.fromEntries(
    Object.entries(faked).map(([name, fn]) => [
      name,
      (...args: unknown[]) =>
        fake.active
          ? (fn as (...a: unknown[]) => unknown)(...args)
          : (actual as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!(...args),
    ]),
  );
  return { ...actual, ...wrapped, default: { ...actual, ...wrapped } };
});

const platform = process.platform;
const setPlatform = (value: string) =>
  Object.defineProperty(process, 'platform', { value, configurable: true });

const HOME = '/srv/runner';
const MARKER = '/etc/runlane/runner-account';
const files = () => fake.files as Record<string, Node>;

function provisioned() {
  fake.files = {
    [MARKER]: { content: `1000:1000:${HOME}\n/data/server\n`, mode: 0o644 },
    '/etc/runlane': { dir: true },
    [HOME]: { dir: true, uid: 1000, mode: 0o700 },
    [`${HOME}/projects`]: { dir: true, uid: 1000, mode: 0o755 },
    '/proc/sys/kernel/osrelease': { content: '6.8.0-generic' },
  } satisfies Record<string, Node>;
  fake.user = { uid: 1000, gid: 1000, homedir: HOME, username: 'runner' };
}

afterEach(() => {
  fake.active = false;
  setPlatform(platform);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe.skipIf(platform === 'win32')('runner account on Linux and macOS', () => {
  beforeEach(() => {
    setPlatform('linux');
    provisioned();
    fake.active = true;
    vi.spyOn(process, 'getuid').mockReturnValue(1000);
    vi.spyOn(process, 'getgroups').mockReturnValue([1000]);
  });

  test('accepts the account the administrator set up', () => {
    expect(runnerAccount(HOME)).toEqual({ home: HOME, projects: `${HOME}/projects` });
  });

  test.each<[string, () => void]>([
    ['there is no marker', () => delete files()[MARKER]],
    ['the marker belongs to the account', () => (files()[MARKER]!.uid = 1000)],
    ['the marker is writable by others', () => (files()[MARKER]!.mode = 0o666)],
    ['the marker is a directory', () => (files()[MARKER]!.dir = true)],
    ['the configuration belongs to the account', () => (files()['/etc/runlane']!.uid = 1000)],
    ['the configuration is group writable', () => (files()['/etc/runlane']!.mode = 0o775)],
    ['the configuration is no directory', () => (files()['/etc/runlane']!.dir = false)],
    ['the marker is empty', () => (files()[MARKER]!.content = '')],
    ['it runs as root', () => (fake.user.uid = 0)],
    ['the process has another user', () => vi.spyOn(process, 'getuid').mockReturnValue(1001)],
    ['another account was provisioned', () => (fake.user.uid = 1001)],
    ['the group differs', () => (fake.user.gid = 1001)],
    ['there is an extra group', () => vi.spyOn(process, 'getgroups').mockReturnValue([1000, 27])],
    ['Docker is reachable', () => (files()['/var/run/docker.sock'] = { access: 2 })],
    ['Podman is reachable', () => (files()['/run/podman.sock'] = { access: 2 })],
    ['nothing is protected', () => (files()[MARKER]!.content = `1000:1000:${HOME}\n`)],
    ['a protected path is relative', () => (files()[MARKER]!.content = `1000:1000:${HOME}\ndata`)],
    ['protected data is readable', () => (files()['/data/server'] = { access: 4 })],
    ['protected data can be entered', () => (files()['/data/server'] = { access: 1 })],
    ['the home is missing', () => delete files()[HOME]],
    ['the home is a file', () => (files()[HOME]!.dir = false)],
    ['the home belongs to root', () => (files()[HOME]!.uid = 0)],
    ['the home is open to others', () => (files()[HOME]!.mode = 0o750)],
    ['the account has another home', () => (fake.user.homedir = '/root')],
    ['the marker names another home', () => (files()[MARKER]!.content = '1000:1000:/x\n/data')],
    ['the home is a link', () => (files()[HOME]!.content = '/srv/elsewhere')],
    ['there is no projects directory', () => delete files()[`${HOME}/projects`]],
    ['projects is a file', () => (files()[`${HOME}/projects`]!.dir = false)],
    ['projects belongs to someone else', () => (files()[`${HOME}/projects`]!.uid = 0)],
    ['projects is writable by others', () => (files()[`${HOME}/projects`]!.mode = 0o757)],
  ])('refuses to start when %s', (_name, violate) => {
    violate();
    expect(() => runnerAccount(HOME)).toThrow('getrenntes Runner-Konto');
  });

  test('macOS tolerates its two standard groups, Linux does not', () => {
    vi.spyOn(process, 'getgroups').mockReturnValue([1000, 12, 61]);
    expect(() => runnerAccount(HOME)).toThrow();
    setPlatform('darwin');
    expect(runnerAccount(HOME).home).toBe(HOME);
  });

  describe('under WSL', () => {
    const wsl = (interop: string, mounts: string) => {
      files()['/proc/sys/kernel/osrelease'] = { content: '6.6.0-microsoft-standard-WSL2' };
      files()['/proc/sys/fs/binfmt_misc'] = { dir: true, content: interop };
      files()['/proc/mounts'] = { content: mounts };
    };

    test('is fine without access to Windows', () => {
      wsl('register,status', 'sda / ext4 rw 0 0');
      expect(runnerAccount(HOME).home).toBe(HOME);
    });

    test.each([
      ['Windows programs can be started', 'WSLInterop-late,status', ''],
      ['a Windows drive is mounted', 'status', 'C: /mnt/c drvfs rw 0 0'],
      ['a drive is mounted through 9p', 'status', 'C: /mnt/c 9p rw,aname=drvfs 0 0'],
    ])('refuses when %s', (_name, interop, mounts) => {
      wsl(interop, mounts);
      expect(() => runnerAccount(HOME)).toThrow('getrenntes Runner-Konto');
    });
  });
});

describe.skipIf(platform === 'win32')('runner account on Windows', () => {
  const directory = '/pf/Runlane Runner';
  const account = `${directory}/account.json`;
  const sid = 'S-1-5-21-1-2-3-1001';
  const stored = (value: unknown) => (files()[account] = { content: JSON.stringify(value) });

  beforeEach(() => {
    setPlatform('win32');
    vi.stubEnv('ProgramFiles', '/pf');
    vi.stubEnv('SystemRoot', '/windows');
    fake.user = { uid: -1, gid: -1, homedir: 'x', username: 'RunlaneRunner' };
    fake.whoami = { '/user': `"host\\runlanerunner","${sid}"`, '/groups': '"Users"' };
    fake.files = {
      [directory]: { dir: true },
      [`${directory}/state`]: { dir: true },
      [`${directory}/state/projects`]: { dir: true },
    } satisfies Record<string, Node>;
    stored({ sid, protectedPaths: ['/data'] });
    fake.active = true;
  });

  test('accepts the dedicated account and keeps its state beside the configuration', () => {
    expect(runnerAccount('ignored')).toEqual({
      home: `${directory}/state`,
      projects: `${directory}/state/projects`,
    });
  });

  test('protected data that exists but answers with access denied stays protected', () => {
    files()['/data'] = { dir: true, error: 'EPERM' };
    files()['/data/master.key'] = { error: 'EACCES' };
    expect(runnerAccount('ignored').home).toBe(`${directory}/state`);
  });

  test.each<[string, () => void]>([
    ['another user runs it', () => (fake.user.username = 'someone')],
    ['there is no configuration', () => delete files()[account]],
    ['the configuration is a directory', () => (files()[account]!.dir = true)],
    ['the installation is no directory', () => (files()[directory]!.dir = false)],
    ['the identifier is not a user', () => stored({ sid: 'S-1-5-18', protectedPaths: ['/data'] })],
    ['the user differs', () => (fake.whoami['/user'] = '"x","S-1-5-21-9-9-9-9"')],
    ['it is an administrator', () => (fake.whoami['/groups'] = '"S-1-5-32-544"')],
    ['it may use Docker', () => (fake.whoami['/groups'] = '"host\\docker-users"')],
    ['the protected list is missing', () => stored({ sid })],
    ['the protected list is empty', () => stored({ sid, protectedPaths: [] })],
    ['a protected path is relative', () => stored({ sid, protectedPaths: ['data'] })],
    ['protected data can be listed', () => (files()['/data'] = { dir: true })],
    ['a secret file can be opened', () => (files()['/data/runlane.db'] = {})],
    [
      'the probe fails for an unclear reason',
      () => (files()['/data'] = { dir: true, error: 'EIO' }),
    ],
    ['the state is missing', () => delete files()[`${directory}/state`]],
    ['projects is a file', () => (files()[`${directory}/state/projects`]!.dir = false)],
  ])('refuses to start when %s', (_name, violate) => {
    violate();
    expect(() => runnerAccount('ignored')).toThrow('getrenntes Runner-Konto');
  });
});

describe('paths inside the runner account', () => {
  const root = mkdtempSync(join(tmpdir(), 'runlane-account-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'projects', 'app'), { recursive: true, mode: 0o700 });

  test('only true descendants count as below', () => {
    const base = resolve('/a/b');
    expect(below(base, resolve('/a/b/c'))).toBe(true);
    // A name that merely starts with two dots is an ordinary child.
    expect(below(base, resolve('/a/b/..c'))).toBe(true);
    for (const other of ['/a/b', '/a', '/a/bc', '/x']) {
      expect(below(base, resolve(other)), other).toBe(false);
    }
  });

  test('refuses a directory outside the home', () => {
    expect(() => assertPrivatePath(root, tmpdir())).toThrow('im Runner-Konto');
  });

  test('accepts an existing private directory', () => {
    expect(() => assertPrivatePath(root, join(root, 'projects', 'app'))).not.toThrow();
  });

  test('a missing directory passes only if it may be absent', () => {
    const path = join(root, 'projects', 'new', 'deeper');
    expect(() => assertPrivatePath(root, path)).toThrow('fehlt oder ist nicht geschützt');
    expect(() => assertPrivatePath(root, path, { mayBeAbsent: true })).not.toThrow();
  });

  test.skipIf(platform === 'win32')('refuses files, links and shared directories', () => {
    writeFileSync(join(root, 'file'), '');
    symlinkSync(join(root, 'projects'), join(root, 'link'));
    mkdirSync(join(root, 'shared'));
    chmodSync(join(root, 'shared'), 0o770 | 0o002);
    for (const name of ['file', 'link', 'shared']) {
      expect(() => assertPrivatePath(root, join(root, name), { mayBeAbsent: true }), name).toThrow(
        'nicht geschützt',
      );
    }
  });
});
