import { existsSync, readdirSync } from 'node:fs';
import { renderSystemText, type SystemText } from '@runlane/shared';
import { join } from 'node:path';
import { onPath } from './capabilities.ts';

const requirements: Record<string, string[]> = {
  'pubspec.yaml': ['dart'],
  'composer.json': ['php', 'composer'],
  'package.json': ['node'],
  'pnpm-lock.yaml': ['pnpm'],
  'package-lock.json': ['npm'],
  'pyproject.toml': ['python3'],
  'uv.lock': ['uv'],
  gradlew: ['java'],
  'project.godot': ['godot'],
  'go.mod': ['go'],
  'Cargo.toml': ['cargo'],
};

const IGNORED = new Set(['node_modules', 'vendor', 'dist', 'build']);
const MAX_DIRS = 200;

/**
 * Guess the tools of a checkout from its manifests, without executing anything. Only a hint: a
 * change to a text file needs none of them, and `setup_command` may still install them.
 */
export function checkWorkspace(
  root: string,
  available = onPath,
): { tools: string[]; missing: string[] } {
  const entries = readdirSync(root, { withFileTypes: true });
  const children = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED.has(e.name))
    .map((e) => e.name)
    .sort()
    .slice(0, MAX_DIRS);
  const tools = new Set(['git']);
  for (const dir of ['', ...children]) {
    for (const [file, commands] of Object.entries(requirements)) {
      if (!existsSync(join(root, dir, file))) continue;
      for (const command of commands) tools.add(command);
      if (
        file === 'pubspec.yaml' &&
        ['android', 'ios', 'web', '.metadata'].some((marker) => existsSync(join(root, dir, marker)))
      )
        tools.add('flutter');
    }
    if (existsSync(join(root, dir, 'android', 'app'))) tools.add('adb');
  }
  if (entries.some((e) => e.name.endsWith('.uproject'))) tools.add('UnrealEditor');
  return { tools: [...tools], missing: [...tools].filter((tool) => !available(tool)) };
}

/**
 * A run that cannot start because this runner or its configuration lacks something. Repeating it
 * would fail the same way, and nothing has happened outside (P4-3).
 */
export class ConfigError extends Error {
  readonly exitReason:
    'missing_tools' | 'agent_login_missing' | 'runner_configuration' | 'repo_path_missing';

  /** Code of the message, if it is one of Runlane's own texts. */
  readonly text: SystemText | undefined;

  constructor(exitReason: ConfigError['exitReason'], message: string | SystemText) {
    super(typeof message === 'string' ? message : renderSystemText('de', message));
    this.exitReason = exitReason;
    this.text = typeof message === 'string' ? undefined : message;
  }
}

/** Tools the project declares as mandatory. Called after `setup_command`, which may install them. */
export function assertRequiredTools(required: readonly string[] = [], available = onPath): void {
  const missing = required.filter((tool) => !available(tool));
  if (missing.length)
    throw new ConfigError('missing_tools', {
      code: 'log.tools_required',
      params: { tools: missing.join(', ') },
    });
}
