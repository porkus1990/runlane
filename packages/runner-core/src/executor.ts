/**
 * Executor interface (PLAN 6.2). A new agent CLI is one file in `executors/` plus one entry in
 * `executors/index.ts`; the runner does everything else (workspace, events, limits, protocol).
 */
import type { RunEventData, RunResult, RunUsage } from '@runlane/shared';
import type { Restriction } from './mcp.ts';
import type { TerminalControl, TerminalSink } from './terminal/control.ts';

export interface DetectResult {
  installed: boolean;
  version: string | null;
  /** `null` if the executor cannot tell. */
  authenticated: boolean | null;
  detail?: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  /** Which tier of the model choice `auto` (PLAN 6.8) this model is by default. */
  tier?: 'small' | 'strong';
  tools?: string[] | undefined;
  context_bytes?: number | undefined;
  data_classes?: ('standard' | 'restricted')[] | undefined;
}

export const DISPLAYS = ['headless', 'herdr', 'tmux', 'web-terminal'] as const;
export type Display = (typeof DISPLAYS)[number];

/** Setting of a runner; anything unknown means `headless`. */
export function displayFrom(value: string | undefined): Display {
  return DISPLAYS.find((display) => display === value) ?? 'headless';
}

export interface RunContext {
  runId: string;
  /** Git worktree of the run, or an empty folder for runs without a repository. */
  workdir: string;
  prompt: string;
  /** JSON file for e.g. `--mcp-config`; lives outside the worktree and is deleted after the run. */
  mcpConfigPath: string | null;
  /**
   * Complete environment for the agent process: the runner's environment without Runlane and git
   * hosting credentials, plus the secrets released for this run. Pass it as `env` when spawning.
   */
  env: Record<string, string>;
  /** `null` or `auto` means the default of the executor. */
  model: string | null;
  maxRuntimeMin: number;
  maxCostUsd: number | null;
  strictCostMicros?: number | undefined;
  display: Display;
  /** The agent may only read inside `workdir`: no shell, no writing, no web. */
  /** Read-only run that may still hand in its result with `report_result` (review, P4-5). */
  reportOnly?: boolean;
  readOnly?: boolean;
  /**
   * Set by the approval level (PLAN 7.4). `plan`: the plan is not approved yet, change nothing.
   * `every_step`: no tool that reaches outside the work directory without an approval.
   */
  restrict?: Restriction | undefined;
  /**
   * Set for runs without a repository (PLAN 6.6): the only built-in tools the agent may have, `[]`
   * for none. Only executors with `restrictsTools` get such runs.
   */
  builtinTools?: readonly string[];
  /**
   * Call with the pid of the agent's process group right after spawning it (the process must be
   * its own group leader). The runner records it so that a later start can end a group that
   * outlived a crashed runner (HL-1). Executors without own process may ignore it.
   */
  onSpawn?: (pid: number) => void;
  /** Short name of the card (`SLUG-42`), e.g. for the terminal window. */
  label?: string;
  /** Takes the screen of the `web-terminal` display. */
  terminal?: TerminalSink;
  /** Session to continue (`run.session_ref`), e.g. a Claude session id. */
  resumeSessionRef: string | null;
}

export interface RunOutcome {
  status: 'succeeded' | 'failed' | 'cancelled' | 'timed_out';
  exit_reason: string | null;
  result: RunResult | null;
  usage: RunUsage | null;
  session_ref: string | null;
  /** When a usage limit of the provider resets (`exit_reason` `usage_limit`). */
  retry_at?: string | undefined;
}

export interface RunHandle {
  /**
   * Normalised events; ends when the run ends. Emit `status: needs_input` before waiting for
   * `sendInput` and `status: running` afterwards.
   */
  events: AsyncIterable<RunEventData>;
  sendInput(text: string): Promise<void>;
  /** Stops the agent; `wait()` must resolve afterwards. */
  cancel(): Promise<void>;
  wait(): Promise<RunOutcome>;
  /** Owner actions of the web terminal; other displays ignore them. */
  terminal?(control: TerminalControl): void;
  /** Only for executors that handle approval decisions themselves. */
  approval?(approvalId: string, decision: ApprovalOutcome, note: string | null): Promise<void>;
}

export type ApprovalOutcome = 'approved' | 'rejected' | 'expired';

export interface Executor {
  id: string;
  /** Honours `RunContext.builtinTools`. */
  restrictsTools?: boolean;
  strictCostFixture?: true;
  detect(): Promise<DetectResult>;
  models(): Promise<ModelInfo[]>;
  start(ctx: RunContext): Promise<RunHandle>;
}
