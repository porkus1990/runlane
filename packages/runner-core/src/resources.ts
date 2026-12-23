/**
 * Optional resource limits for agent processes of a normal (non-container) runner (HL-10).
 * Off by default: without the variables the command is returned unchanged.
 *
 *  - `RUNLANE_AGENT_MEMORY_MAX_MB`: memory limit; needs `systemd-run --user --scope` (Linux).
 *  - `RUNLANE_AGENT_CPU_NICE`: niceness 1..19 (0 = unchanged); POSIX `nice`.
 *  - `RUNLANE_AGENT_NOFILE`: `ulimit -n`; POSIX shell.
 *
 * What cannot be applied is reported as a warning for the run; the agent still starts.
 * Sources: systemd-run(1) (`--user`, `--scope`, `-p`), systemd.resource-control(5) (`MemoryMax=`),
 * nice(1), and the POSIX `ulimit` builtin.
 */
import { spawnSync } from 'node:child_process';
import { readEnv } from './env-alias.ts';

export interface AgentLimits {
  memoryMaxMb: number | null;
  nice: number | null;
  nofile: number | null;
  /** Variables with an unusable value, ignored. */
  invalid: string[];
}

function integer(value: string | undefined, min: number, max: number): number | null | 'bad' {
  if (value === undefined) return null;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return 'bad';
  return parsed;
}

export function agentLimits(env: Record<string, string | undefined>): AgentLimits {
  const invalid: string[] = [];
  const read = (name: string, min: number, max: number): number | null => {
    const value = integer(readEnv(env, name), min, max);
    if (value === 'bad') {
      invalid.push(`RUNLANE_${name}`);
      return null;
    }
    return value === 0 && name === 'AGENT_CPU_NICE' ? null : value;
  };
  return {
    memoryMaxMb: read('AGENT_MEMORY_MAX_MB', 1, 16_777_216),
    nice: read('AGENT_CPU_NICE', 0, 19),
    nofile: read('AGENT_NOFILE', 1, 16_777_216),
    invalid,
  };
}

export interface WrapContext {
  platform?: NodeJS.Platform;
  /** Whether `systemd-run --user --scope` works for this user. */
  systemdScope?: () => boolean;
}

export interface WrappedCommand {
  command: string;
  args: string[];
  warnings: string[];
}

let scopeProbe: boolean | undefined;

/** Tries `systemd-run --user --scope true` once; the answer is cached for the process. */
export function systemdScopeAvailable(): boolean {
  scopeProbe ??=
    spawnSync('systemd-run', ['--user', '--scope', '--quiet', 'true'], {
      stdio: 'ignore',
      timeout: 5000,
    }).status === 0;
  return scopeProbe;
}

/** Forgets the cached probe. For tests. */
export function resetScopeProbe(): void {
  scopeProbe = undefined;
}

/** Fixed text: limits, command and arguments only arrive as positional parameters. */
const LIMIT_SCRIPT = [
  'nofile=$1; nice=$2; shift 2',
  'if [ -n "$nofile" ]; then ulimit -n "$nofile" || echo "runlane: ulimit -n failed" >&2; fi',
  'if [ -n "$nice" ]; then exec nice -n "$nice" "$@"; fi',
  'exec "$@"',
].join('\n');

export function wrapAgentCommand(
  command: string,
  args: string[],
  limits: AgentLimits,
  context: WrapContext = {},
): WrappedCommand {
  const platform = context.platform ?? process.platform;
  const warnings = limits.invalid.map((name) => `${name} ist ungültig und wird ignoriert.`);
  const wanted = limits.memoryMaxMb !== null || limits.nice !== null || limits.nofile !== null;
  if (!wanted) return { command, args, warnings };
  if (platform === 'win32') {
    warnings.push(
      'Ressourcenlimits für Agenten gibt es unter Windows nicht; sie werden ignoriert.',
    );
    return { command, args, warnings };
  }

  let outerCommand = command;
  let outerArgs = args;
  if (limits.nice !== null || limits.nofile !== null) {
    outerCommand = 'sh';
    outerArgs = [
      '-c',
      LIMIT_SCRIPT,
      'runlane-agent',
      limits.nofile === null ? '' : String(limits.nofile),
      limits.nice === null ? '' : String(limits.nice),
      command,
      ...args,
    ];
  }

  if (limits.memoryMaxMb !== null) {
    if (platform === 'linux' && (context.systemdScope ?? systemdScopeAvailable)()) {
      outerArgs = [
        '--user',
        '--scope',
        '--quiet',
        '-p',
        `MemoryMax=${limits.memoryMaxMb}M`,
        '--',
        outerCommand,
        ...outerArgs,
      ];
      outerCommand = 'systemd-run';
    } else {
      warnings.push(
        `RUNLANE_AGENT_MEMORY_MAX_MB wird nicht angewendet: ${platform === 'linux' ? 'systemd-run --user --scope ist hier nicht nutzbar' : 'nur unter Linux mit systemd möglich'}. Nice und Dateilimit gelten trotzdem.`,
      );
    }
  }
  return { command: outerCommand, args: outerArgs, warnings };
}

/** Reads the limits from the process environment and wraps; `warn` gets every warning. */
export function applyAgentLimits(
  command: string,
  args: string[],
  warn: (message: string) => void,
  env: Record<string, string | undefined> = process.env,
): { command: string; args: string[] } {
  const wrapped = wrapAgentCommand(command, args, agentLimits(env));
  for (const message of wrapped.warnings) warn(message);
  return { command: wrapped.command, args: wrapped.args };
}
