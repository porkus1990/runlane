/**
 * `werkbank runner install`: a systemd user unit for Linux and WSL (PLAN 13, AP 6.2).
 * Unit syntax: systemd.service(5), systemd.exec(5), systemd.syntax(7).
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { websocketUrl } from '@werkbank/runner-core/transport';
import { parseCli } from './cli.ts';

export const UNIT_NAME = 'werkbank-runner.service';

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
}

/** One quoted word of `ExecStart=` or `Environment=`; `%` starts a specifier. */
function quote(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('Zeilenumbrüche sind in Werten nicht erlaubt.');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

/** `ExecStart=` additionally expands `$`. */
const word = (value: string) => quote(value).replace(/\$/g, () => '$$');

export function renderUnit(options: { command: string[]; path: string; envFile: string }): string {
  return `# Von „werkbank runner install“ erzeugt; wird beim nächsten Aufruf überschrieben.
[Unit]
Description=Runlane Runner
# Gibt nach fünf schnellen Abbrüchen auf (z. B. Token abgelehnt).
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
ExecStart=${options.command.map(word).join(' ')}
# git, gh, claude und andere Werkzeuge: der PATH der Installation.
Environment=${quote(`PATH=${options.path}`)}
# Optional, eigene Variablen (z. B. CLAUDE_CONFIG_DIR, WERKBANK_GIT_TOKEN).
EnvironmentFile=-${options.envFile.replace(/%/g, '%%')}
Restart=on-failure
RestartSec=30
# Nur der Runner bekommt SIGTERM und bricht seine Läufe selbst ab.
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=default.target
`;
}

/** Writes a file that only the owner can read, replacing an existing one atomically. */
function writePrivate(path: string, content: string): void {
  const temp = `${path}.tmp`;
  rmSync(temp, { force: true });
  writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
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
  const { env, home, log } = deps;
  if (deps.platform === 'win32') {
    throw new Error('Unter Windows: deploy/windows/install-runner.ps1 (siehe docs/betrieb.md).');
  }
  if (deps.platform !== 'linux') throw new Error('Die Einrichtung gibt es nur für Linux und WSL.');
  if (argv.some((a) => a === '--token' || a.startsWith('--token='))) {
    throw new Error(
      '--token gibt es bei „install“ nicht (Prozessliste). WERKBANK_RUNNER_TOKEN setzen oder eingeben.',
    );
  }
  const start = !argv.includes('--no-start');
  // Same options and checks as `runner` itself; the token is handled separately below.
  const options = parseCli(['runner', ...argv.filter((a) => a !== '--no-start')], {
    WERKBANK_SERVER: env.WERKBANK_SERVER,
    WERKBANK_RUNNER_DATA: env.WERKBANK_RUNNER_DATA ?? join(home, '.werkbank-runner'),
    WERKBANK_RUNNER_TOKEN: 'unused',
  });
  if (!options) {
    log('Verwendung: werkbank runner install --server <url> [--no-start] (siehe --help)');
    return;
  }
  websocketUrl(options.server);

  const xdg = (name: string, fallback: string) => {
    const value = env[name];
    return value && isAbsolute(value) ? value : join(home, fallback);
  };
  const config = xdg('XDG_CONFIG_HOME', '.config');
  const configDir = join(config, 'werkbank-runner');
  const tokenFile = join(configDir, 'token');
  const unitDir = join(config, 'systemd', 'user');
  const unitFile = join(unitDir, UNIT_NAME);

  let token = env.WERKBANK_RUNNER_TOKEN?.trim();
  if (!token && !existsSync(tokenFile)) token = (await deps.askToken())?.trim();
  if (!token && !existsSync(tokenFile)) {
    throw new Error('Kein Token: WERKBANK_RUNNER_TOKEN setzen oder im Terminal eingeben.');
  }
  if (token && /\s/.test(token)) throw new Error('Das Token darf keine Leerzeichen enthalten.');

  let program = resolve(deps.program);
  if (program.endsWith('.mjs')) {
    const target = join(xdg('XDG_DATA_HOME', '.local/share'), 'werkbank-runner');
    mkdirSync(target, { recursive: true });
    const copy = join(target, 'werkbank-runner.mjs');
    if (copy !== program) {
      copyFileSync(program, `${copy}.tmp`);
      renameSync(`${copy}.tmp`, copy);
    }
    program = copy;
  }

  const command = [deps.node, program, 'runner', '--server', options.server];
  command.push('--token-file', tokenFile, '--data', options.dataDir);
  command.push('--max-parallel', String(options.maxParallel));
  for (const [name, count] of Object.entries(options.resources)) {
    command.push('--resource', `${name}=${count}`);
  }
  for (const label of options.labels) command.push('--label', label);
  const path = [...new Set((env.PATH ?? '').split(delimiter).filter((p) => isAbsolute(p)))];
  const unit = renderUnit({ command, path: path.join(delimiter), envFile: join(configDir, 'env') });

  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  chmodSync(configDir, 0o700);
  if (token) writePrivate(tokenFile, `${token}\n`);
  else chmodSync(tokenFile, 0o600);
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(unitFile, unit);
  log(`Token:  ${tokenFile} (nur für dich lesbar)`);
  log(`Dienst: ${unitFile}`);

  if (!start) {
    log('Starten: systemctl --user daemon-reload');
    log(`         systemctl --user enable --now ${UNIT_NAME}`);
    return;
  }
  try {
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
