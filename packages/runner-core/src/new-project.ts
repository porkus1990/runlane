/**
 * The runner's part of "new project" (PLAN 6.7, 10.2): the marker the server puts on the code run,
 * and the follow-up hooks of this machine (step 5). Hooks come only from a file on the runner,
 * read once at start; nothing the server or an agent sends can name a command. They are started
 * without a shell, with each placeholder filled into a single argument.
 */
import {
  renderSystemText,
  type SystemCode,
  type SystemParam,
  type SystemText,
} from '@runlane/shared';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { JsonRecord, RunEventData } from '@runlane/shared';
import { readEnv } from './env-alias.ts';
import { agentEnv } from './env.ts';
import { preferExisting } from './legacy-path.ts';
import { exec } from './process.ts';
import { authEnv, gitEnv, type Workspace } from './worktrees.ts';

/** Read and removed by the runner, like `runlane_restrict`. */
export const NEW_PROJECT_KEY = 'runlane_new_project';
/** Key of the Werkbank era (sent as well, for older runners). */
export const LEGACY_NEW_PROJECT_KEY = 'werkbank_new_project';

/** Names and addresses end up in paths and hook arguments. */
export const PROJECT_NAME_PATTERN = /^(?!.*\.git$)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SAFE_URL = /^(?!-)[A-Za-z0-9:/._~%@+-]+$/;
const SAFE_PATH = /^(?!-)[A-Za-z0-9._/~-]+$/;

const markerSchema = z.object({
  name: z.string().regex(PROJECT_NAME_PATTERN),
  repo_url: z.string().regex(SAFE_URL),
  /** Wanted place below the runner's `projects_root`; `null`: `<projects_root>/<name>`. */
  path: z.string().max(500).nullable(),
  /** The server created this repository empty and no run has filled it yet. */
  empty: z.boolean(),
});
export type NewProjectMarker = z.infer<typeof markerSchema>;

export function newProjectOf(config: JsonRecord | null): NewProjectMarker | undefined {
  const found = markerSchema.safeParse(
    config?.[NEW_PROJECT_KEY] ?? config?.[LEGACY_NEW_PROJECT_KEY],
  );
  return found.success ? found.data : undefined;
}

export const hooksConfigSchema = z.strictObject({
  /** Where new projects are checked out on this machine. */
  projects_root: z.string().min(1).optional(),
  hooks: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        /** Program and arguments; `{name}`, `{path}`, `{repo_url}` are filled per argument. */
        command: z
          .array(z.string())
          .min(1)
          .refine((c) => !c[0]!.includes('{'), 'Der Programmname darf keine Platzhalter haben.'),
      }),
    )
    .default([]),
});
export type HooksConfig = z.infer<typeof hooksConfigSchema>;
export type LoadedHooks = HooksConfig & { error?: string; errorText?: SystemText };

const HOOK_TIMEOUT_MS = 5 * 60_000;

const home = (path: string) =>
  path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;

export function defaultHooksFile(env = process.env): string {
  return (
    readEnv(env, 'HOOKS_FILE') ??
    preferExisting(
      join(homedir(), '.config', 'runlane', 'hooks.json'),
      join(homedir(), '.config', 'werkbank', 'hooks.json'),
    )
  );
}

export function loadHooks(file = defaultHooksFile()): LoadedHooks {
  if (!existsSync(file)) return { hooks: [] };
  try {
    return hooksConfigSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    const errorText: SystemText = {
      code: 'log.hooks_invalid',
      params: { file, message: (error as Error).message },
    };
    return { hooks: [], error: renderSystemText('de', errorText), errorText };
  }
}

/** Resolves symlinks of the part of a path that exists. */
function real(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(real(parent), basename(path));
}

/** The folder of the project; `null` if the wish points outside `projects_root`. */
export function projectPath(root: string, marker: NewProjectMarker): string | null {
  const wish = marker.path?.trim() || marker.name;
  if (!SAFE_PATH.test(wish)) return null;
  const base = resolve(home(root));
  const target = resolve(base, home(wish));
  return real(target).startsWith(real(base) + sep) ? target : null;
}

interface FollowUpInput {
  marker: NewProjectMarker;
  workspace: Workspace;
  token: string | undefined;
  config: LoadedHooks;
  log: (
    message: string,
    level?: Extract<RunEventData, { type: 'log' }>['payload']['level'],
    text?: SystemText,
  ) => void;
  signal: AbortSignal;
}

/** Clones the new project and runs the hooks; returns what went wrong, it never fails the run. */
export async function followUp(input: FollowUpInput): Promise<string[]> {
  const { marker, config, log, signal } = input;
  const problems: string[] = [];
  const problem = (code: SystemCode, params?: Record<string, SystemParam>) => {
    const text: SystemText = { code, ...(params && { params }) };
    const message = renderSystemText('de', text);
    problems.push(message);
    log(message, 'warn', text);
  };
  const note = (code: SystemCode, params: Record<string, SystemParam>) => {
    const text: SystemText = { code, params };
    log(renderSystemText('de', text), 'info', text);
  };
  if (config.errorText) {
    problems.push(config.error!);
    log(config.error!, 'warn', config.errorText);
  }

  let path: string | null = null;
  if (config.projects_root) {
    const target = projectPath(config.projects_root, marker);
    if (!target) problem('log.place_outside');
    else if (existsSync(target) && readdirSync(target).length > 0) {
      problem('log.folder_not_empty', { path: target });
    } else {
      try {
        await clone(input, target);
        path = target;
        note('log.project_placed', { path: target });
      } catch (error) {
        signal.throwIfAborted();
        problem('log.clone_failed', { path: target, message: (error as Error).message });
      }
    }
  }

  const values: Record<string, string | null> = {
    name: marker.name,
    path,
    repo_url: marker.repo_url,
  };
  for (const hook of config.hooks) {
    const missing = hook.command.some((part) => part.includes('{path}')) && !path;
    if (missing) {
      problem('log.hook_no_folder', { name: hook.name });
      continue;
    }
    const [program, ...args] = hook.command.map((part) =>
      part.replace(/\{(name|path|repo_url)\}/g, (_, key: string) => values[key] ?? ''),
    );
    try {
      const done = await exec(home(program!), args, {
        // Never the new repository: a relative program must not come from what the agent wrote.
        cwd: homedir(),
        env: {
          ...agentEnv(process.env),
          RUNLANE_PROJECT_NAME: marker.name,
          RUNLANE_PROJECT_PATH: path ?? '',
          RUNLANE_REPO_URL: marker.repo_url,
          // Deprecated names, still set for existing hook scripts (E-01).
          WERKBANK_PROJECT_NAME: marker.name,
          WERKBANK_PROJECT_PATH: path ?? '',
          WERKBANK_REPO_URL: marker.repo_url,
        },
        signal,
        timeoutMs: HOOK_TIMEOUT_MS,
      });
      if (done.code === 0) note('log.hook_done', { name: hook.name });
      else {
        const output = `${done.stdout}\n${done.stderr}`.trim().slice(-500);
        problem('log.hook_failed_code', { name: hook.name, code: String(done.code), output });
      }
    } catch (error) {
      signal.throwIfAborted();
      problem('log.hook_failed', { name: hook.name, message: (error as Error).message });
    }
  }
  return problems;
}

/** A normal clone for the human; the token goes through the environment and is not stored. */
async function clone({ workspace, token, signal }: FollowUpInput, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const done = await exec('git', ['clone', '--quiet', '--', workspace.remoteUrl, target], {
    env: gitEnv(authEnv(workspace.remoteUrl, token)),
    signal,
    timeoutMs: 15 * 60_000,
  });
  if (done.code !== 0) throw new Error(done.stderr.trim().slice(-500));
}
