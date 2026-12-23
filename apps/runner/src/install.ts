/**
 * `runlane runner install`: a systemd user unit for Linux and WSL (PLAN 13, AP 6.2).
 * Unit syntax: systemd.service(5), systemd.exec(5), systemd.syntax(7).
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, hostname } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { readEnv, readSecretEnv } from '@runlane/runner-core/env-alias';
import { preferExisting } from '@runlane/runner-core/legacy-path';
import { websocketUrl } from '@runlane/runner-core/transport';
import { defaultRunnerData, parseCli } from './cli.ts';
import { assertPrivatePath, below, runnerAccount } from './account.ts';
import { readCredential, readPending, writePrivate } from './credentials.ts';
import {
  cancelPending,
  pairRunner,
  removeCredential,
  secureOrigin,
  type Credential,
} from './pairing.ts';

export const UNIT_NAME = 'runlane-runner.service';
/** Unit of the Werkbank era; replaced by `UNIT_NAME` on the next install (HR-2). */
export const LEGACY_UNIT_NAME = 'werkbank-runner.service';
const LEGACY_CONFIG_FILES = [
  'token',
  'env',
  'server',
  'credential',
  'credential-previous',
  'pairing-pending',
];

export interface InstallDeps {
  env: Record<string, string | undefined>;
  home: string;
  platform: NodeJS.Platform;
  /** Node binary and runner program the service starts. */
  node: string;
  program: string;
  /** Asks for the token without echo; `null` without a terminal. */
  askToken: () => Promise<string | null>;
  systemctl: (args: string[]) => void;
  log: (line: string) => void;
  checkAccount?: typeof runnerAccount;
  fetcher?: typeof fetch;
  pollInterval?: number;
}

/** One quoted word of `ExecStart=` or `Environment=`; `%` starts a specifier. */
function quote(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('Zeilenumbrüche sind in Werten nicht erlaubt.');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

/** `ExecStart=` additionally expands `$`. */
const word = (value: string) => quote(value).replace(/\$/g, () => '$$');

export function renderUnit(options: {
  command: string[];
  path: string;
  envFile: string;
  managed?: boolean;
}): string {
  return `# Von „runlane runner install“ erzeugt; wird beim nächsten Aufruf überschrieben.
[Unit]
Description=Runlane Runner
# Gibt nach fünf schnellen Abbrüchen auf (z. B. Token abgelehnt).
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
ExecStart=${options.command.map(word).join(' ')}
# git, gh, claude und andere Werkzeuge: der PATH der Installation.
Environment=${quote(`PATH=${options.path}`)}
# Optional, eigene Variablen (z. B. CLAUDE_CONFIG_DIR, RUNLANE_GIT_TOKEN).
EnvironmentFile=-${options.envFile.replace(/%/g, '%%')}
${options.managed ? 'NoNewPrivileges=true\nUMask=0077\nLimitCORE=0\n' : ''}Restart=on-failure
RestartSec=30
# Nur der Runner bekommt SIGTERM und bricht seine Läufe selbst ab.
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=default.target
`;
}

function askHidden(): Promise<string | null> {
  if (!process.stdin.isTTY) return Promise.resolve(null);
  process.stdout.write('API-Token (Recht „runner“, Eingabe bleibt unsichtbar): ');
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((done) => {
    input.question('', (answer) => {
      input.close();
      process.stdout.write('\n');
      done(answer);
    });
  });
}

function defaultDeps(): InstallDeps {
  return {
    env: process.env,
    home: homedir(),
    platform: process.platform,
    node: process.execPath,
    // In the single-file build this is the bundle itself, in a checkout `src/bin.ts`.
    program: fileURLToPath(
      import.meta.url.endsWith('.ts') ? new URL('./bin.ts', import.meta.url) : import.meta.url,
    ),
    askToken: askHidden,
    systemctl: (args) => void execFileSync('systemctl', ['--user', ...args], { stdio: 'inherit' }),
    log: (line) => console.log(line),
  };
}

export async function runInstall(argv: string[], deps = defaultDeps()): Promise<void> {
  const { env, log } = deps;
  const desktop = argv.includes('--desktop-service');
  if (desktop && !['darwin', 'win32'].includes(deps.platform)) {
    throw new Error('Das native Installationsprogramm richtet den Dienst ein.');
  }
  if (!desktop && deps.platform === 'win32') {
    throw new Error('Unter Windows: deploy/windows/install-runner.ps1 (siehe docs/betrieb.md).');
  }
  if (!desktop && deps.platform !== 'linux')
    throw new Error('Auf macOS die Runner-Einrichtung aus dem Solo-Paket öffnen.');
  if (argv.some((a) => a === '--token' || a.startsWith('--token='))) {
    throw new Error(
      '--token gibt es bei „install“ nicht (Prozessliste). RUNLANE_RUNNER_TOKEN setzen oder eingeben.',
    );
  }
  const start = !argv.includes('--no-start');
  const rePair = argv.includes('--re-pair');
  const envToken = readSecretEnv(env, 'RUNNER_TOKEN')?.trim();
  const manual = argv.includes('--manual-token') || !!envToken;
  if (rePair && manual) throw new Error('--re-pair und --manual-token schließen sich aus.');
  const verified = desktop ? (deps.checkAccount ?? runnerAccount)(deps.home) : undefined;
  const home = verified?.home ?? deps.home;
  // Same options and checks as `runner` itself; the token is handled separately below.
  const options = parseCli(
    [
      'runner',
      ...argv.filter(
        (a) => !['--desktop-service', '--no-start', '--re-pair', '--manual-token'].includes(a),
      ),
    ],
    {
      RUNLANE_SERVER: readEnv(env, 'SERVER'),
      RUNLANE_RUNNER_DATA:
        (desktop ? undefined : readEnv(env, 'RUNNER_DATA')) ?? defaultRunnerData(home),
      RUNLANE_RUNNER_TOKEN: 'unused',
    },
  );
  if (!options) {
    log(
      'Verwendung: runlane runner install --server <url> [--no-start] [--re-pair | --manual-token]',
    );
    return;
  }
  websocketUrl(options.server);

  const xdg = (name: string, fallback: string) => {
    const value = env[name];
    return !desktop && value && isAbsolute(value) ? value : join(home, fallback);
  };
  const config = xdg('XDG_CONFIG_HOME', '.config');
  const configDir = join(config, 'runlane-runner');
  const legacyConfigDir = join(config, 'werkbank-runner');
  const tokenFile = join(configDir, 'token');
  const credentialFile = join(configDir, 'credential');
  const pendingFile = join(configDir, 'pairing-pending');
  const previousFile = join(configDir, 'credential-previous');
  const serverFile = join(configDir, 'server');
  const unitDir = join(config, 'systemd', 'user');
  const unitFile = join(unitDir, UNIT_NAME);
  const legacyUnitFile = join(unitDir, LEGACY_UNIT_NAME);
  const server = secureOrigin(options.server);
  const account = verified ?? (deps.checkAccount ?? runnerAccount)(home);
  if (
    options.dataDir === account.projects ||
    below(account.projects, options.dataDir) ||
    below(options.dataDir, account.projects)
  )
    throw new Error('Arbeitsverzeichnis und freigegebene Projekte brauchen getrennte Ordner.');
  assertPrivatePath(account.home, options.dataDir, { mayBeAbsent: true });
  mkdirSync(options.dataDir, { mode: 0o700, recursive: true });
  assertPrivatePath(account.home, configDir, { mayBeAbsent: true });
  // Access of the Werkbank era is taken over once, into a new folder only: a later `unpair` must not
  // be undone by copying the old files again. The old folder stays as it is.
  const takeOver = !existsSync(configDir) && existsSync(legacyConfigDir);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (takeOver) {
    assertPrivatePath(account.home, legacyConfigDir);
    for (const name of LEGACY_CONFIG_FILES) {
      const from = join(legacyConfigDir, name);
      if (!existsSync(from)) continue;
      copyFileSync(from, join(configDir, name));
      chmodSync(join(configDir, name), 0o600);
    }
  }
  if (!desktop) assertPrivatePath(account.home, unitDir, { mayBeAbsent: true });
  const managed = !manual && (rePair || existsSync(credentialFile) || !existsSync(tokenFile));
  let token = envToken;
  let credential: Credential | null = null;
  if (managed) {
    credential = readCredential(credentialFile);
    if (credential && !rePair && credential.server !== server) {
      throw new Error('Dieser Zugang gehört zu einem anderen Server. Verwende --re-pair.');
    }
  } else {
    if (existsSync(credentialFile))
      throw new Error('Melde den gekoppelten Runner zuerst mit „runner unpair“ ab.');
    const existingServer = existsSync(serverFile) && readFileSync(serverFile, 'utf8').trim();
    if (existingServer && existingServer !== server && !token && !manual) {
      throw new Error(
        'Dieser Zugang gehört zu einem anderen Server. Verwende --manual-token für einen neuen Zugang.',
      );
    }
    if (!token && (manual || !existsSync(tokenFile))) token = (await deps.askToken())?.trim();
    if (!token && (manual || !existsSync(tokenFile))) {
      throw new Error('Kein Token: Gib ein Runner-Token im Terminal ein.');
    }
    if (token && /\s/.test(token)) throw new Error('Das Token darf keine Leerzeichen enthalten.');
  }

  let program = resolve(deps.program);
  if (!desktop && program.endsWith('.mjs')) {
    const target = join(xdg('XDG_DATA_HOME', '.local/share'), 'runlane-runner');
    assertPrivatePath(home, target, { mayBeAbsent: true });
    mkdirSync(target, { recursive: true });
    const copy = join(target, 'runlane-runner.mjs');
    if (copy !== program) {
      copyFileSync(program, `${copy}.tmp`);
      renameSync(`${copy}.tmp`, copy);
    }
    program = copy;
  }

  const command = [deps.node, program, 'runner', '--server', server];
  command.push(
    ...(managed
      ? ['--credential-file', credentialFile]
      : ['--token-file', tokenFile, '--isolated']),
  );
  command.push('--data', options.dataDir);
  command.push('--max-parallel', String(options.maxParallel));
  for (const [name, count] of Object.entries(options.resources)) {
    command.push('--resource', `${name}=${count}`);
  }
  for (const label of options.labels) command.push('--label', label);
  const path = [...new Set((env.PATH ?? '').split(delimiter).filter((p) => isAbsolute(p)))];
  const unit = renderUnit({
    command,
    path: path.join(delimiter),
    envFile: join(configDir, 'env'),
    managed: true,
  });

  if (deps.platform !== 'win32') chmodSync(configDir, 0o700);
  if (!desktop) {
    mkdirSync(unitDir, { recursive: true });
    writeFileSync(unitFile, unit);
  }
  if (managed) {
    const stale = readPending(pendingFile);
    if (stale) {
      if (credential?.token !== stale.token) await cancelPending(stale, deps.fetcher);
      rmSync(pendingFile);
    }
    const previous = readCredential(previousFile);
    if (previous) {
      if (previous.token !== credential?.token) await removeCredential(previous, deps.fetcher);
      rmSync(previousFile);
    }
    if (!credential || rePair || Date.parse(credential.expires_at) <= Date.now()) {
      const interrupt = new AbortController();
      const stop = () => interrupt.abort();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      try {
        const next = await pairRunner({
          server,
          name: hostname().slice(0, 100),
          log,
          fetcher: deps.fetcher,
          pollInterval: deps.pollInterval,
          signal: interrupt.signal,
          savePending: (pending) => writePrivate(pendingFile, JSON.stringify(pending)),
          clearPending: () => rmSync(pendingFile, { force: true }),
        });
        if (credential) writePrivate(previousFile, JSON.stringify(credential));
        writePrivate(credentialFile, JSON.stringify(next));
        rmSync(pendingFile);
        if (credential) {
          await removeCredential(credential, deps.fetcher);
          rmSync(previousFile);
        }
        credential = next;
      } finally {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
      }
    }
    log(
      `Zugang gültig bis ${credential.expires_at}. Erneuern: runner install --re-pair --server ${server}`,
    );
  } else {
    if (token) writePrivate(tokenFile, `${token}\n`);
    else chmodSync(tokenFile, 0o600);
    writePrivate(serverFile, `${server}\n`);
    log(`Token:  ${tokenFile} (nur für dich lesbar)`);
  }
  if (desktop) return;
  log(`Dienst: ${unitFile}`);
  const hadLegacyUnit = existsSync(legacyUnitFile);

  if (!start) {
    log('Starten: systemctl --user daemon-reload');
    log(`         systemctl --user enable --now ${UNIT_NAME}`);
    return;
  }
  try {
    // Two runners with the same token would fight over the work: the old service goes.
    if (hadLegacyUnit) {
      try {
        deps.systemctl(['disable', '--now', LEGACY_UNIT_NAME]);
      } catch {
        // Already stopped or never enabled.
      }
      rmSync(legacyUnitFile, { force: true });
      log(`Alter Dienst ${LEGACY_UNIT_NAME} entfernt.`);
    }
    deps.systemctl(['daemon-reload']);
    deps.systemctl(['enable', UNIT_NAME]);
    // `restart` also picks up a new program or new options on a second install.
    deps.systemctl(['restart', UNIT_NAME]);
  } catch {
    throw new Error(
      'systemctl --user ist fehlgeschlagen. Unter WSL muss systemd aktiv sein (docs/betrieb.md).',
    );
  }
  log(`Läuft. Protokoll: journalctl --user -u ${UNIT_NAME} -f`);
  log('Damit der Dienst ohne Anmeldung läuft: loginctl enable-linger');
}

export async function runUnpair(deps = defaultDeps()): Promise<void> {
  const config = deps.env.XDG_CONFIG_HOME;
  const base = config && isAbsolute(config) ? config : join(deps.home, '.config');
  // An access of the Werkbank era that was never installed again is revoked where it lies.
  const dir = preferExisting(join(base, 'runlane-runner'), join(base, 'werkbank-runner'));
  const unitDir = join(base, 'systemd', 'user');
  const unitName =
    !existsSync(join(unitDir, UNIT_NAME)) && existsSync(join(unitDir, LEGACY_UNIT_NAME))
      ? LEGACY_UNIT_NAME
      : UNIT_NAME;
  const credentialFile = join(dir, 'credential');
  const pendingFile = join(dir, 'pairing-pending');
  const previousFile = join(dir, 'credential-previous');
  const credential = readCredential(credentialFile);
  const pending = readPending(pendingFile);
  const previous = readCredential(previousFile);
  const tokenFile = join(dir, 'token');
  const serverFile = join(dir, 'server');
  const manual = existsSync(tokenFile) && existsSync(serverFile);
  if (credential) await removeCredential(credential, deps.fetcher);
  if (pending) await cancelPending(pending, deps.fetcher);
  if (previous) await removeCredential(previous, deps.fetcher);
  if (manual) {
    await removeCredential(
      {
        server: readFileSync(serverFile, 'utf8').trim(),
        token: readFileSync(tokenFile, 'utf8').trim(),
      },
      deps.fetcher,
    );
  }
  for (const file of [
    credentialFile,
    pendingFile,
    previousFile,
    ...(manual ? [tokenFile, serverFile] : []),
  ])
    rmSync(file, { force: true });
  deps.systemctl(['disable', '--now', unitName]);
  deps.log('Runner-Zugang widerrufen und Dienst angehalten.');
}
