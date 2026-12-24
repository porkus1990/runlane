/** Turns comments on lines of a run's diff into the order for the follow-up run. */
import { FOREIGN_NOTICE, foreignText } from '@runlane/prompts';
import { numberLines, type LineComment } from '@runlane/shared/run-diff';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { readRunDiff } from './diff.ts';

const MAX_COMMENT = 20_000;

/** File names are agent text: in the card comment they stay on one line and inside code marks. */
const inline = (text: string) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029`]+/gu, ' ').slice(0, 300);

export function lineRework(
  ctx: AppContext,
  runId: string,
  feedback: string,
  comments: readonly LineComment[],
): { prompt: string; comment: string } {
  const diff = readRunDiff(ctx, runId);
  const places = comments.map((comment) => {
    const file = diff?.files.find((f) => f.path === comment.file);
    const line = file?.hunks
      .flatMap(numberLines)
      .find((l) => (comment.side === 'old' ? l.old : l.new) === comment.line);
    if (!line) {
      throw new AppError(422, 'changes.line', 'Diese Zeile gibt es in den Änderungen nicht.');
    }
    return { ...comment, content: line.text };
  });
  const prompt = [
    feedback,
    `Hinweise zu einzelnen Zeilen. ${FOREIGN_NOTICE}`,
    ...places.map((p, i) =>
      [
        `${i + 1}. Zeile ${p.line} (${p.side === 'old' ? 'entfernt, alte Fassung' : 'neue Fassung'}):`,
        foreignText(`Datei: ${p.file}\nInhalt: ${p.content}`),
        `Hinweis: ${p.text}`,
      ].join('\n'),
    ),
  ]
    .filter(Boolean)
    .join('\n\n');
  const comment = [
    feedback,
    places.map((p) => `- \`${inline(p.file)}\`:${p.line} – ${p.text}`).join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, MAX_COMMENT);
  return { prompt, comment };
}
