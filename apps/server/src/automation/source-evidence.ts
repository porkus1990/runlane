import type { Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { cardRef } from '../board/common.ts';
import { linkFor } from '../flows/links.ts';
import { digest } from '../flows/http.ts';

// Only structured, provider-specific identities. A word, copied label, arbitrary
// link embedded in prose, redirection or title never constitutes shared identity.
function identity(input: unknown) {
  if (typeof input !== 'string' || input.length > 600) return;
  const urls = [
    /^https:\/\/github\.com\/([a-z0-9._-]+)\/([a-z0-9._-]+)\/issues\/([1-9]\d*)\/?$/i,
    /^https:\/\/([a-z0-9-]+)\.atlassian\.net\/browse\/([a-z][a-z0-9_]*-[1-9]\d*)\/?$/i,
    /^https:\/\/linear\.app\/([a-z0-9_-]+)\/issue\/([a-z][a-z0-9_]*-[1-9]\d*)(?:\/[a-z0-9_-]+)?\/?$/i,
    /^https:\/\/([a-z0-9-]+)\.sentry\.io\/issues\/([1-9]\d*)\/?$/i,
  ];
  for (const [i, re] of urls.entries()) {
    const m = re.exec(input);
    if (m) return [i, ...m.slice(1).map((x) => x.toLowerCase())];
  }
}
const key = (id: string) => 'evidence:' + id;
function provider(c: Card) {
  const ref = c.external_ref;
  return ref?.provider === 'sync' ? ref.type : ref?.provider;
}
// The work operation store already provides a unique key per card, an indexed
// project-scoped group and automatic deletion on purge. No source body is copied.
export function captureEvidence(ctx: AppContext, card: Card, reference?: unknown) {
  const kind = provider(card);
  if (!kind || !['github', 'git-issues', 'git-files', 'linear', 'jira', 'sentry'].includes(kind))
    return;
  const ref = card.external_ref;
  const mirror = kind === 'git-files';
  const expected = (
    { github: 0, 'git-issues': 0, jira: 1, linear: 2, sentry: 3 } as Record<string, number>
  )[kind];
  const matched = identity(mirror ? reference : ref?.url);
  const a = ctx.repos.automation;
  const operation = key(card.id);
  const previous = a.operation(operation);
  const remote =
    kind === 'git-issues' ? ctx.repos.syncSources.get(String(ref?.['source_id'])) : undefined;
  const config = remote?.config as { provider?: string; base_url?: string } | undefined;
  if (
    !matched ||
    ref?.type === 'regression' ||
    (!mirror && expected !== matched[0]) ||
    (kind === 'git-issues' &&
      (remote?.connector !== 'git-issues' ||
        !config ||
        (config.provider ?? 'github') !== 'github' ||
        config.base_url !== undefined ||
        String(ref?.['external_board_id']).toLowerCase() !== matched[1] + '/' + matched[2] ||
        ref?.id !== matched[3])) ||
    (kind === 'github' &&
      ref?.id.toLowerCase() !== matched[1] + '/' + matched[2] + '#' + matched[3])
  ) {
    if (previous) a.operations.delete(previous.id);
    return;
  }
  const root_id = 'evidence:' + digest([card.project_id, matched]);
  const fingerprint = digest(ref);
  if (previous?.root_id === root_id && previous.fingerprint === fingerprint) return;
  const values = {
    card_id: card.id,
    operation,
    root_id,
    fingerprint,
    state: mirror ? 'reference' : 'original',
  };
  if (previous) a.operations.update(previous.id, values);
  else a.operations.create(values);
}
export function importedEvidence(ctx: AppContext, card: Card) {
  const project = ctx.repos.projects.get(card.project_id);
  const a = ctx.repos.automation;
  const current = a.operation(key(card.id));
  if (!current || !project || current.fingerprint !== digest(card.external_ref)) return [];
  const group = a.spending(current.root_id).flatMap((entry) => {
    if (!entry.operation.startsWith('evidence:')) return [];
    const c = ctx.repos.cards.get(entry.card_id);
    if (
      !c ||
      c.project_id !== card.project_id ||
      c.archived ||
      entry.fingerprint !== digest(c.external_ref)
    )
      return [];
    return [{ entry, c }];
  });
  // Several possible authorities are ambiguous. Keep their cards separate.
  if (group.filter((row) => row.entry.state === 'original').length !== 1) return [];
  return group
    .filter(({ c }) => c.id !== card.id)
    .map(({ c }) => ({
      id: c.id,
      provider: provider(c)!,
      ref: cardRef(project, c),
    }));
}
export function alreadyCommissioned(ctx: AppContext, card: Card) {
  if (!card.external_ref) return false;
  return importedEvidence(ctx, card).some(({ id }) => {
    const order = ctx.repos.automation.byCard(id);
    return !!order && !['observed', 'revoked'].includes(order.intent.state);
  });
}

// A local index only. Imports made before this version already have immutable
// issue references. Never scrape the stored Cockpit body for a missing URL.
export function indexExisting(ctx: AppContext, after: number) {
  const rows = ctx.db.$client
    .prepare(
      `
   SELECT c.rowid AS cursor,c.id FROM cards c
   WHERE c.rowid>? AND c.external_ref IS NOT NULL AND c.archived=0
   AND json_extract(c.external_ref,'$.provider') IN ('github','jira','sentry','linear','sync')
   AND json_extract(c.external_ref,'$.type') IN ('issue','git-issues')
   AND NOT EXISTS(SELECT 1 FROM work_operations o WHERE o.operation='evidence:'||c.id)
   ORDER BY c.rowid LIMIT 100`,
    )
    .all(after) as { cursor: number; id: string }[];
  if (!rows.length) return null;
  ctx.db.transaction(() => {
    for (const row of rows) {
      const c = ctx.repos.cards.get(row.id);
      if (!c || !c.external_ref) continue;
      if (
        c.external_ref.provider === 'sync' &&
        !ctx.repos.syncItems
          .listByCard(c.id)
          .some(
            (item) =>
              item.link_id === c.external_ref?.['link_id'] &&
              item.external_id === c.external_ref?.id,
          )
      )
        continue;
      if (
        !['sync', 'github'].includes(c.external_ref.provider) &&
        linkFor(ctx, c.id)?.item !== c.external_ref.id
      )
        continue;
      captureEvidence(ctx, c);
    }
  });
  return rows.length < 100 ? null : rows.at(-1)!.cursor;
}
