/**
 * The old issue service on the engine (SY-6): "sync now" of a project (or of one repository, after a webhook of the
 * old address) runs the matching `git-issues` links and answers in the form of the old service, so callers of the
 * deprecated route and the diagnostics keep working.
 */
import type { SyncFilter, SyncResult, SyncSummary } from '../issues/service.ts';
import type { AppContext } from '../context.ts';
import type { SyncEngine } from './engine/index.ts';
import { issueLinksOf, reconcileProject } from './git-issues-link.ts';

const MESSAGES: Record<string, string> = {
  unauthorized: 'Keine Berechtigung oder Verbindung ungültig.',
  not_found: 'Repository nicht gefunden.',
  invalid_config: 'Die Konfiguration der Quelle passt nicht.',
  rate_limited: 'GitHub-Limit erreicht.',
  transient: 'GitHub ist nicht erreichbar.',
  permanent: 'Der Abgleich ist fehlgeschlagen.',
};

export async function syncLinksViaEngine(
  ctx: AppContext,
  engine: Pick<SyncEngine, 'runLink'>,
  filter: SyncFilter,
  nowMs: number,
): Promise<SyncResult> {
  const result: SyncResult = { imported: 0, errors: [], truncated: [], paused_until: null };
  const wanted = filter.repo ? `${filter.repo.owner}/${filter.repo.name}`.toLowerCase() : null;
  for (const project of ctx.repos.projects.list()) {
    if (project.archived || (filter.projectId && project.id !== filter.projectId)) continue;
    // A changed `issue_sync` takes effect at once (the settings event only switches the links as well).
    reconcileProject(ctx, project);
    for (const { link, board } of issueLinksOf(ctx, project.id)) {
      if (link.status === 'paused') continue;
      if (wanted && board.external_board_id.toLowerCase() !== wanted) continue;
      const until = Date.parse(link.next_run_at ?? '');
      if (link.last_error_code === 'rate_limited' && until > nowMs) {
        // Paused by the host: no request until then.
        note(result, new Date(until).toISOString());
        continue;
      }
      const outcome = await engine.runLink(link.id);
      if (outcome.status === 'succeeded') {
        result.imported += outcome.counts['created'] ?? 0;
        const cut = outcome.counts['truncated'] ?? 0;
        if (cut > 0) result.truncated.push({ repo: board.external_board_id, count: cut });
      } else if (outcome.status === 'failed') {
        const code = outcome.errorCode ?? 'permanent';
        result.errors.push(
          `${board.external_board_id}: ${MESSAGES[code] ?? MESSAGES['permanent']}`,
        );
      }
      const fresh = ctx.repos.syncLinks.get(link.id);
      if (fresh?.last_error_code === 'rate_limited' && fresh.next_run_at)
        note(result, fresh.next_run_at);
    }
  }
  return result;
}

function note(result: SyncResult, until: string): void {
  if (!result.paused_until || until < result.paused_until) result.paused_until = until;
}

/** For the diagnostics: is a list cut, is a pause active (read from the links). */
export function summarizeLinks(ctx: AppContext, nowMs: number): SyncSummary {
  let truncated = false;
  let paused = null as string | null;
  for (const project of ctx.repos.projects.list()) {
    if (project.archived) continue;
    for (const { link } of issueLinksOf(ctx, project.id)) {
      if (link.status === 'paused') continue;
      if (link.last_error_code === 'truncated') truncated = true;
      if (link.last_error_code === 'rate_limited' && Date.parse(link.next_run_at ?? '') > nowMs) {
        const at = link.next_run_at!;
        if (paused === null || at < paused) paused = at;
      }
    }
  }
  return { truncated, paused_until: paused };
}
