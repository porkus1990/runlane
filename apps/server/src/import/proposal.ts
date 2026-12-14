/** Reads the agent's answer and turns analyses into a preview (PLAN 10.1 steps 3, 4 and 6). */
import { z } from 'zod';
import {
  DEFAULT_COLUMNS,
  importProposalSchema,
  type ColumnRole,
  type ImportProposal,
} from '@werkbank/shared';
import type { GroupPreview, ImportGroup, ImportState, ImportTask, PreviewCard } from './types.ts';

const MAX_CARDS = 50;

/** The JSON object in an answer: the last fenced block, else everything between the braces. */
export function extractJson(text: string): unknown {
  const fenced = [...text.matchAll(/```json\s*\n([\s\S]*?)\n\s*```/g)].at(-1)?.[1];
  const candidate = fenced ?? text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    throw new Error('Die Antwort enthält kein lesbares JSON.');
  }
}

const shape = importProposalSchema.shape;
const card = shape.cards.element;
const record = z.record(z.string(), z.unknown());
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const texts = (value: unknown) => list(value).filter((v) => typeof v === 'string');
const command = (value: unknown) => text(value).trim().slice(0, 500) || null;

/**
 * Forgiving about details (unknown priority, missing list), strict about substance: a card needs a
 * title and a source, otherwise it is left out with a warning.
 */
export function parseProposal(answer: string): ImportProposal {
  const parsed = record.safeParse(extractJson(answer));
  if (!parsed.success || !(text(parsed.data.summary) || Array.isArray(parsed.data.cards))) {
    throw new Error('Die Antwort ist kein Import-Vorschlag.');
  }
  const raw = parsed.data;
  const warnings = texts(raw.warnings);
  let dropped = 0;
  const cards = list(raw.cards)
    .slice(0, MAX_CARDS)
    .flatMap((entry) => {
      const value = record.safeParse(entry).data ?? {};
      const kind = card.shape.kind.safeParse(value.kind).data ?? 'code';
      const result = card.safeParse({
        title: text(value.title).trim().slice(0, 300),
        body: text(value.body),
        kind,
        priority: card.shape.priority.safeParse(value.priority).data ?? 'mittel',
        labels: texts(value.labels).slice(0, 10),
        source: text(value.source).trim().slice(0, 300),
        evidence: text(value.evidence).slice(0, 2000),
      });
      if (result.success) return [result.data];
      dropped++;
      return [];
    });
  if (dropped > 0) warnings.push(`${dropped} Karten ohne Titel oder Quelle wurden ausgelassen.`);
  const columns = list(raw.columns).flatMap((entry) => {
    const value = record.safeParse(entry).data ?? {};
    const role = shape.columns.element.shape.role.safeParse(value.role).data;
    const name = text(value.name).trim().slice(0, 80);
    // Automation is never taken from the agent: it read untrusted texts.
    return role && name ? [{ name, role, trigger: null }] : [];
  });
  return importProposalSchema.parse({
    summary: text(raw.summary).slice(0, 2000),
    stack: texts(raw.stack).slice(0, 20),
    test_command: command(raw.test_command),
    setup_command: command(raw.setup_command),
    columns,
    cards,
    rules: text(raw.rules).slice(0, 10_000),
    warnings,
  });
}

/** Card movement (PLAN 7.2) needs these; otherwise the standard board is proposed. */
const NEEDED: ColumnRole[] = ['backlog', 'running', 'waiting', 'review', 'done'];

export function proposedColumns(proposal: ImportProposal | undefined) {
  const own = proposal?.columns ?? [];
  const usable = NEEDED.every((role) => own.some((c) => c.role === role));
  return (usable ? own : DEFAULT_COLUMNS).map(({ name, role }) => ({ name, role }));
}

export const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** The open issue a card comes from, if its source names one. */
function issueOf(source: string, issues: ImportTask['issues']) {
  const number = /(?:issues?\s*#?|#|\/issues\/)(\d+)/i.exec(source)?.[1];
  return issues.find((i) => i.number === Number(number)) ?? null;
}

/** Words that show a task works on the repository: it then needs files or a shell. */
const REPO_WORK =
  /`|\b[\w./-]+\.(?:[cm]?[jt]sx?|json|md|py|php|dart|ya?ml|toml|go|rs|java|kt|sh|sql|vue|css|html)\b|\b(?:repo\w*|code\w*|datei\w*|tests?|testen|build\w*|commit\w*|branch|skript\w*|readme|todo|fixme|bug\w*|fix\w*|refactor\w*|implement\w*|funktion\w*|feature|endpunkt\w*|api|migration\w*|konfig\w*|abhängigkeit\w*|dependenc\w*|doku\w*|workflow)\b/iu;
/** Sending something or putting something into a calendar. */
const OUTWARD =
  /(?:mail|nachricht|einladung)\w*.*?\b(?:send|schick|schreib|verschick)|\b(?:send|schick|schreib|verschick)\w*.*?(?:mail|nachricht|einladung)|termin\w*.*?\b(?:anleg|eintrag|einstell|vereinbar|erstell)|\b(?:leg|trag|vereinbar|erstell)\w*.*?termin|kalendereintrag/isu;
const INQUIRY = /recherch|vergleich|evaluier|markt|anbieter|alternativen|informier|herausfinden/iu;

/**
 * Every imported project has a repository, and there the agents of `action` and `research` cards
 * cannot run commands. So these kinds need positive evidence; everything else is `code`.
 */
export function importKind(card: {
  title: string;
  body: string;
  kind: PreviewCard['kind'];
}): PreviewCard['kind'] {
  const text = `${card.title}\n${card.body}`;
  if (REPO_WORK.test(text)) return 'code';
  if (card.kind === 'action') return OUTWARD.test(text) ? 'action' : 'code';
  if (card.kind === 'research') return INQUIRY.test(text) ? 'research' : 'code';
  return 'code';
}

export interface ExistingCards {
  refs: ReadonlySet<string>;
  titles: ReadonlySet<string>;
}

export function buildPreview(
  state: ImportState,
  group: ImportGroup,
  existing: ExistingCards,
): GroupPreview {
  const analyses = group.repo_keys.flatMap((key) => {
    const task = state.tasks.find((t) => t.kind === 'analysis' && t.repo_key === key);
    return task ? [{ key, task }] : [];
  });
  const several = group.repo_keys.length > 1;
  const repoName = (key: string) => state.repos.find((r) => r.key === key)?.name ?? key;
  const first = analyses.find((a) => a.task.proposal)?.task.proposal ?? undefined;
  const join = (values: string[]) => values.filter(Boolean).join('\n\n');

  const seen = new Set<string>();
  const cards: PreviewCard[] = [];
  let known = 0;
  for (const { key, task } of analyses) {
    for (const proposed of task.proposal?.cards ?? []) {
      const issue = issueOf(proposed.source, task.issues);
      const id = issue
        ? `${key}#${issue.number}`
        : `${key}|${normalize(proposed.source)}|${normalize(proposed.title)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      if (existing.refs.has(id) || existing.titles.has(normalize(proposed.title))) {
        known++;
        continue;
      }
      const kind = proposed.kind === 'research' || proposed.kind === 'action';
      cards.push({
        ...proposed,
        kind: importKind({
          ...proposed,
          kind: kind ? (proposed.kind as 'research' | 'action') : 'code',
        }),
        labels: several ? [...new Set([...proposed.labels, repoName(key)])] : proposed.labels,
        key: id,
        repo_key: key,
        issue,
      });
    }
  }
  return {
    group_id: group.id,
    summary: join(analyses.map((a) => a.task.proposal?.summary ?? '')),
    stack: [...new Set(analyses.flatMap((a) => a.task.proposal?.stack ?? []))],
    test_command: first?.test_command ?? null,
    setup_command: first?.setup_command ?? null,
    rules: join(
      analyses.map(({ key, task }) => {
        const rules = task.proposal?.rules.trim();
        return rules && several ? `${repoName(key)}:\n${rules}` : (rules ?? '');
      }),
    ),
    warnings: analyses.flatMap(({ key, task }) =>
      [...task.warnings, ...(task.proposal?.warnings ?? []), ...(task.error ? [task.error] : [])]
        .filter(Boolean)
        .map((warning) => (several ? `${repoName(key)}: ${warning}` : warning)),
    ),
    columns: proposedColumns(first),
    cards,
    known_cards: known,
  };
}
