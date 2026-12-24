/**
 * The changes of a code run: what the runner uploads, what the server stores and what the web
 * shows. Everything in it (paths, lines) comes from the agent and is plain text.
 */
import { z } from 'zod';

export const DIFF_LIMITS = {
  /** Body of the upload. */
  bytes: 2 * 1024 * 1024,
  files: 500,
  /** Longer lines are cut off. */
  lineChars: 2000,
  /** Larger files come without content. */
  fileBytes: 1024 * 1024,
} as const;

const CUT_MARK = ' …';
const lineSchema = z
  .string()
  .min(1)
  .max(DIFF_LIMITS.lineChars + 1 + CUT_MARK.length)
  .regex(/^[ +-]/);
const count = z.number().int().min(0).max(1e9);

const hunkSchema = z.strictObject({
  old_start: count,
  new_start: count,
  header: z.string().max(200),
  /** Each line starts with ` `, `+` or `-`. */
  lines: z.array(lineSchema),
});

export const diffFileSchema = z.strictObject({
  path: z.string().min(1).max(4096),
  old_path: z.string().min(1).max(4096).optional(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'type_changed']),
  additions: count,
  deletions: count,
  binary: z.boolean().optional(),
  /** Why the content is missing: the file or the whole diff is too large. */
  omitted: z.enum(['too_large', 'limit']).optional(),
  hunks: z.array(hunkSchema),
});

export const runDiffSchema = z.strictObject({
  files: z.array(diffFileSchema).max(DIFF_LIMITS.files),
  /** Changed files beyond the limit, not listed. */
  more: count,
  /** The runner pushes the branch into the local repository itself. */
  mergeable: z.boolean(),
});

export type DiffFile = z.infer<typeof diffFileSchema>;
export type DiffHunk = z.infer<typeof hunkSchema>;
export type RunDiff = z.infer<typeof runDiffSchema>;

export interface NumberedLine {
  kind: ' ' | '+' | '-';
  old: number | null;
  new: number | null;
  text: string;
}

export function numberLines(hunk: DiffHunk): NumberedLine[] {
  let before = hunk.old_start;
  let after = hunk.new_start;
  return hunk.lines.map((line) => {
    const kind = line[0] as NumberedLine['kind'];
    return {
      kind,
      old: kind === '+' ? null : before++,
      new: kind === '-' ? null : after++,
      text: line.slice(1),
    };
  });
}

/** A comment on one line. `file` is the new path; `side` `old` names a removed line. */
export const lineCommentSchema = z.strictObject({
  file: z.string().min(1).max(4096),
  side: z.enum(['old', 'new']),
  line: z.number().int().min(1).max(1e9),
  text: z.string().trim().min(1).max(2000),
});
export type LineComment = z.infer<typeof lineCommentSchema>;
export const MAX_LINE_COMMENTS = 50;

/** Answer of `GET /api/runs/:id/diff`. */
export interface RunDiffView {
  diff: {
    files: (Omit<DiffFile, 'hunks'> & { hunks: { header: string; lines: NumberedLine[] }[] })[];
    more: number;
  } | null;
  branch: string | null;
  /** For a local repository: ready to copy. */
  merge_command: string | null;
}

/**
 * Redacts line by line so that line numbers stay. The lines of a private key block are replaced as
 * a whole, which a pattern on a single line could not do.
 */
export function lineRedactor(redact: (text: string) => string): (line: string) => string {
  let inKey = false;
  return (line) => {
    const begins = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line);
    const ends = /-----END [A-Z ]*PRIVATE KEY-----/.test(line);
    const hide = inKey && !ends;
    inKey = (inKey || begins) && !ends;
    return hide ? '[redacted]' : redact(line);
  };
}

export function clipLine(text: string): string {
  return text.length > DIFF_LIMITS.lineChars
    ? text.slice(0, DIFF_LIMITS.lineChars) + CUT_MARK
    : text;
}
