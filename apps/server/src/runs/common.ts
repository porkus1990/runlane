/** Constants and types shared by the parts of the run service. */
import type { ErrLog } from '../log.ts';
import {
  isFinalStatus,
  RUN_STATUSES,
  type Actor,
  type Approval,
  type ApprovalLevel,
  type JsonRecord,
  type Run,
} from '@runlane/shared';
import { type RepairSource } from './repair.ts';

/** Matches the time after which the hub gives up a silent runner (PLAN 5.6). */
export const LEASE_MS = 90_000;
/** `exit_reason` of runs that were stopped because the server shuts down (HO-2). */
export const INTERRUPTED_BY_SHUTDOWN = 'interrupted_by_shutdown';

export const ACTIVE_STATUSES = RUN_STATUSES.filter((s) => s !== 'queued' && !isFinalStatus(s));
export const OPEN_STATUSES = RUN_STATUSES.filter((s) => !isFinalStatus(s));
/** `reason` of the status event of a question asked with `runlane.ask_user`. */
export const ASKED = 'ask_user';
/** `exit_reason` of a run whose question was answered; the next run continues it. */
export const ANSWERED = 'answered';
/** `exit_reason` of a run whose approval was decided; the next run continues it. */
export const DECIDED = 'decided';
/** `exit_reason` of a run whose agent reported that the task was not carried out. */
export const NOT_COMPLETED = 'not_completed';
/** Kinds that only count as done if the agent said so: nothing else shows what happened. */
export const CONFIRMED_KINDS = ['action', 'research'];
/** Executors that can take tools away from the agent, as `plan` and `every_step` need. */
export const RESTRICTABLE = ['claude-code', 'agent-sdk', 'fake'];
/** Name of the Runlane server in the MCP configuration of a run. */
export const MCP_SERVER_NAME = 'werkbank';
/** Relative: the runner prefixes the address under which it reaches the server. */
export const MCP_PATH = '/api/mcp';
/** The approval gate over HTTP, for the run token. */
export const GATE_PATH = `${MCP_PATH}/gateway`;
/** The plugin gateway of the run (`modules/mcp.ts`). */
export const PLUGINS_PATH = `${MCP_PATH}/plugins`;
/** Kinds whose agents work with mail, calendars and web pages, not with a shell (AP 6.7a). */
export const NO_SHELL_KINDS = ['action', 'research'];

export interface ApprovalInput {
  kind: Approval['kind'];
  title: string;
  /** What is shown to the human; `hash` binds the decision to it. */
  request: JsonRecord;
  /** Text for the card. */
  text: string;
}

export type RunSummary = Omit<Run, 'prompt'>;
export const runSummary = ({ prompt: _prompt, ...run }: Run): RunSummary => run;

export interface EnqueueOptions {
  /** Explicit internal dispatch. Never derived from request fields. */
  mandate?: boolean;
  actor: Actor;
  planAssignment?: { operation_id: string; revision: number; runner_id: string };
  /** Run this one continues: rework (with `feedback`) or retry. */
  parent?: Run | null;
  feedback?: string;
  /** Set for the run that replaces one interrupted by a shutdown: no new attempt, no daily limit. */
  requeue?: boolean;
  /** Repeat of a run that changed nothing (P4-3): does not count against the daily limit. */
  automaticRetry?: boolean;
  /** Automatic rework after red tests or CI (P4-4); limited by `repair_rounds`. */
  repair?: RepairSource;
  /** `feedback` already holds the waiting hints of the card (`messages.ts`). */
  hints?: boolean;
  /** Rework a person asked for: does not count against the daily limit. */
  byPerson?: boolean;
  /** Earliest start (ISO) of an automatic retry after a transient failure (HL-7). */
  notBefore?: string;
  /** `notBefore` only counts while this model would run again: another one has its own limit. */
  limitedModel?: string | null;
  /** Set for the run that continues one with an answered question. */
  answer?: { question: string; answer: string };
  /** Set for the run that continues one after a decision on an approval. */
  approval?: Approval;
  /** Level of the run that is continued. */
  level?: ApprovalLevel;
  /** Settings of the column that triggered the run. */
  trigger?: {
    executor?: string | undefined;
    model?: string | undefined;
    approval_level?: ApprovalLevel | undefined;
  } | null;
}

/**
 * The calls back into the run service that its parts need. The service passes itself, so that a
 * replaced `log`, `random` or `onRunEnded` also counts here.
 */
export interface RunCommands {
  enqueue(cardId: string, options: EnqueueOptions): Run;
  cancel(runId: string, actor: Actor): Run;
  onRunEnded(run: Run): void;
  log: ErrLog;
  random(): number;
}
