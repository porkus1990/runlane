/** The stored changes of a run: saved from the runner, read for the web and for line comments. */
import {
  lineRedactor,
  numberLines,
  runDiffSchema,
  type RunDiff,
  type RunDiffView,
} from '@runlane/shared/run-diff';
import { isFinalStatus, type Run } from '@runlane/shared';
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { AppError, parse } from '../errors.ts';
import { readStored, removeStored, saveFile } from '../storage/files.ts';
import { runRepository } from './content.ts';
import { ownRun } from './state.ts';

export const DIFF_MIME = 'application/vnd.runlane.diff+json';

export const diffUploadSchema = z.strictObject({
  epoch: z.number().int().min(0).optional(),
  diff: runDiffSchema,
});

const stored = (ctx: AppContext, runId: string) =>
  ctx.repos.attachments.listByRun(runId).filter((row) => row.mime_type === DIFF_MIME);

/** Second pass over what the runner sent: the server knows secrets the runner may not. */
function redacted(ctx: AppContext, diff: RunDiff): RunDiff {
  const { redact } = ctx.redactor;
  return {
    ...diff,
    files: diff.files.map((file) => {
      const clean = lineRedactor(redact);
      return {
        ...file,
        path: redact(file.path),
        ...(file.old_path ? { old_path: redact(file.old_path) } : {}),
        hunks: file.hunks.map((hunk) => ({
          ...hunk,
          header: redact(hunk.header),
          lines: hunk.lines.map((line) => line[0] + clean(line.slice(1))),
        })),
      };
    }),
  };
}

/** Only the runner that holds the running run, in its current epoch. */
export function storeRunDiff(
  ctx: AppContext,
  runnerId: string,
  runId: string,
  body: unknown,
): void {
  const { epoch, diff } = parse(diffUploadSchema, body);
  const run = ownRun(ctx, runnerId, runId, { epoch });
  if (!run || isFinalStatus(run.status)) {
    throw new AppError(403, 'changes.forbidden', 'Der Lauf gehört nicht zu diesem Runner.');
  }
  for (const row of stored(ctx, run.id)) removeStored(ctx, row);
  saveFile(ctx, {
    run_id: run.id,
    filename: 'changes.json',
    mime_type: DIFF_MIME,
    data: Buffer.from(JSON.stringify(redacted(ctx, diff))),
  });
}

export function readRunDiff(ctx: AppContext, runId: string): RunDiff | null {
  const row = stored(ctx, runId).at(-1);
  const data = row && readStored(ctx, row);
  if (!data) return null;
  return JSON.parse(data.toString('utf8')) as RunDiff;
}

/** Quoted for a shell: branch names may hold `;`, `$` or backticks. */
function mergeCommand(branch: string): string | null {
  if (branch.startsWith('-')) return null;
  const safe = /^[A-Za-z0-9._/-]+$/.test(branch) ? branch : `'${branch.replaceAll("'", "'\\''")}'`;
  return `git merge ${safe}`;
}

export function runDiffView(ctx: AppContext, run: Run): RunDiffView {
  const diff = readRunDiff(ctx, run.id);
  const card = ctx.repos.cards.get(run.card_id)!;
  const local = runRepository(ctx, card)?.provider === 'local';
  return {
    diff: diff && {
      more: diff.more,
      files: diff.files.map((file) => ({
        ...file,
        hunks: file.hunks.map((hunk) => ({ header: hunk.header, lines: numberLines(hunk) })),
      })),
    },
    branch: run.branch,
    merge_command:
      local && diff?.mergeable && run.status === 'succeeded' && run.branch
        ? mergeCommand(run.branch)
        : null,
  };
}
