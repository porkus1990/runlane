/** Command line of `runlane runner`. */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readEnv, readSecretEnv } from '@runlane/runner-core/env-alias';
import { preferExisting } from '@runlane/runner-core/legacy-path';
import { DISPLAYS, type Display } from '@runlane/runner-core/executor';

const isDisplay = (value: string): value is Display =>
  (DISPLAYS as readonly string[]).includes(value);

/** `~/.runlane-runner`, or the folder of the Werkbank era if only that one exists. */
export const defaultRunnerData = (home: string): string =>
  preferExisting(join(home, '.runlane-runner'), join(home, '.werkbank-runner'));

export const USAGE = `Verwendung: runlane runner --server <url> [--token <token>]

  --server <url>          Adresse des Runlane-Servers (oder RUNLANE_SERVER)
  --token <token>         API-Token mit dem Recht „runner“ (besser: RUNLANE_RUNNER_TOKEN,
                          damit es nicht in der Prozessliste steht)
  --token-file <datei>    liest das Token aus einer Datei oder mit - von stdin
  --data <ordner>         Repos und Worktrees (Standard ~/.runlane-runner;
                          ein vorhandenes ~/.werkbank-runner wird weiterverwendet)
  --max-parallel <n>      gleichzeitige Läufe (Standard 2)
  --resource <name=n>     begrenzte Ressource, mehrfach möglich (z. B. flutter-build=1)
  --display <art>         sichtbare Ausführung: herdr, tmux oder web-terminal (Standard
                          headless, auch RUNLANE_DISPLAY)
  --label <name>          Kennzeichen für die Runner-Auswahl, mehrfach möglich
  --help
  --version

runlane runner install --server <url> [--data …] [--max-parallel …] [--resource …]
                        [--label …] [--no-start] [--re-pair | --manual-token]
                          richtet den Runner als systemd-Benutzerdienst ein (Linux, WSL).
                          Kopplung über einen kurzen Gerätecode. --re-pair erneuert den Zugang.
                          --manual-token fragt ein bestehendes Token verdeckt ab.

runlane runner unpair    widerruft den Zugang und stoppt den Dienst.

RUNLANE_SINGLE_RUN=1   nach dem ersten bestätigten Auftrag beenden
RUNLANE_PROJECTS_ROOT  Ordner, dessen Repositories importiert werden können`;

export interface RunnerCliOptions {
  server: string;
  token: string;
  dataDir: string;
  maxParallel: number;
  resources: Record<string, number>;
  labels: string[];
  display: Display;
}

function positive(value: string, name: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} muss eine Zahl ab 1 sein.`);
  return n;
}

/** `null` means: show the help. Error messages never repeat argument values (token). */
export function parseCli(
  argv: string[],
  env: Record<string, string | undefined>,
): RunnerCliOptions | null {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        server: { type: 'string' },
        token: { type: 'string' },
        data: { type: 'string' },
        'max-parallel': { type: 'string' },
        resource: { type: 'string', multiple: true },
        label: { type: 'string', multiple: true },
        display: { type: 'string' },
        help: { type: 'boolean' },
      },
    });
  } catch {
    throw new Error('Unbekannte oder unvollständige Option.');
  }
  const { values, positionals } = parsed;
  if (values.help) return null;
  if (positionals.length !== 1 || positionals[0] !== 'runner') return null;
  const server = values.server ?? readEnv(env, 'SERVER');
  const token = values.token ?? readSecretEnv(env, 'RUNNER_TOKEN');
  if (!server) throw new Error('--server fehlt.');
  if (!token) throw new Error('--token fehlt (oder RUNLANE_RUNNER_TOKEN).');
  const resources: Record<string, number> = {};
  for (const entry of values.resource ?? []) {
    const [name, count] = entry.split('=');
    if (!name || !count) throw new Error('--resource erwartet name=anzahl.');
    resources[name] = positive(count, '--resource');
  }
  const display = values.display ?? readEnv(env, 'DISPLAY') ?? 'headless';
  if (!isDisplay(display)) {
    throw new Error('--display erwartet headless, herdr, tmux oder web-terminal.');
  }
  return {
    display,
    server,
    token,
    dataDir: resolve(values.data ?? readEnv(env, 'RUNNER_DATA') ?? defaultRunnerData(homedir())),
    maxParallel: positive(values['max-parallel'] ?? '2', '--max-parallel'),
    resources,
    labels: values.label ?? [],
  };
}
