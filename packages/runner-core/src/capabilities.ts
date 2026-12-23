import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Executor } from './executor.ts';
import { MAX_MODEL_NAME, MAX_MODELS, type ReportedCapabilities } from './protocol.ts';

const TOOLS = [
  'git',
  'gh',
  'herdr',
  'tmux',
  'docker',
  'flutter',
  'dart',
  'php',
  'composer',
  'java',
  'node',
  'pnpm',
  'npm',
  'python3',
  'uv',
  'godot',
  'adb',
];

// The fixture is the only executor that can bound the full cost before launch.
export const STRICT_COST_FIXTURE = 'strict-cost-fixture-v1';

export const READ_ONLY_CAPABILITY = 'read-only';
/**
 * Card field that makes a run read-only: no setup command, no publishing, the worktree is removed
 * afterwards. In `card.fields` because `assign` has no field for it yet (docs/handoff/4.2.md).
 */
export const READ_ONLY_FIELD = 'runlane_read_only';
/** Field name of the Werkbank era: cards imported before the rename carry it. */
export const LEGACY_READ_ONLY_FIELD = 'werkbank_read_only';

/** True if a card's fields mark it as imported read-only (either name). */
export const isReadOnlyCard = (fields: Record<string, unknown>): boolean =>
  fields[READ_ONLY_FIELD] === true || fields[LEGACY_READ_ONLY_FIELD] === true;

/** Looks on the PATH without starting anything. */
export function onPath(program: string, path = process.env.PATH ?? ''): boolean {
  const names = process.platform === 'win32' ? [`${program}.exe`, `${program}.cmd`] : [program];
  return path.split(delimiter).some((dir) =>
    names.some((name) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return dir !== '';
      } catch {
        return false;
      }
    }),
  );
}

/** Without `auto`, which is a choice of the board and not a model. */
async function modelsOf(executor: Executor) {
  const models = await executor.models().catch(() => []);
  return models
    .filter((m) => m.id && m.id !== 'auto' && m.id.length <= MAX_MODEL_NAME)
    .slice(0, MAX_MODELS)
    .map((m) => ({ ...m, label: m.label.slice(0, MAX_MODEL_NAME) }));
}

/** Only installed executors are offered; a failing detection counts as not installed. */
export async function detectCapabilities(
  executors: Executor[],
  labels: string[],
): Promise<ReportedCapabilities> {
  const found = await Promise.all(
    executors.map(async (executor) => {
      const detected = await executor.detect().catch(() => null);
      return detected?.installed
        ? {
            id: executor.id,
            authenticated: detected.authenticated,
            noShell: executor.restrictsTools === true,
            strictCostFixture: executor.strictCostFixture === true,
            models: await modelsOf(executor),
          }
        : null;
    }),
  );
  const installed = found.filter((entry) => entry !== null);
  return {
    executors: installed.map((entry) => entry.id),
    models: Object.fromEntries(installed.map((entry) => [entry.id, entry.models])),
    agent_auth: Object.fromEntries(
      installed
        .filter(({ id }) => id !== 'fake')
        .map(({ id, authenticated }) => [
          id,
          authenticated === null ? 'unknown' : authenticated ? 'ready' : 'missing',
        ]),
    ),
    os: process.platform,
    execution: {
      revision: 1,
      isolation: 'none',
      no_shell: installed.filter((entry) => entry.noShell).map((entry) => entry.id),
    },
    // `read-only`: this runner honours read-only runs (import analyses).
    tools: [
      ...TOOLS.filter((tool) => onPath(tool)),
      READ_ONLY_CAPABILITY,
      'local-example',
      ...(installed.some((entry) => entry.strictCostFixture) ? [STRICT_COST_FIXTURE] : []),
    ],
    labels,
  };
}
