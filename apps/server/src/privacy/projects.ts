/**
 * Erasing a project with everything that belongs to it (HD-2b): rows in every table, attachment
 * files, and worktrees, run folders and mirror on the embedded runner. Remote runners keep their
 * own data folder; their worktrees age out with `RUNLANE_WORKTREE_DAYS` (see docs/datenfluss.md).
 */
import { rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { purgeProjectFiles } from '@runlane/runner-core/purge';
import { isFinalStatus, type Project } from '@runlane/shared';
import { storedPath } from '../storage/files.ts';
import type { AppContext } from '../context.ts';
import { removeRunCallLogs } from '../retention/plugin-calls.ts';
import { runService } from '../runs/service.ts';

/** Rows per statement when the big tables are emptied; keeps single statements short. */
const BATCH = 1000;

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(items.slice(i, i + BATCH));
  return out;
}

/** Numbers per table; no contents. Written to the audit log as the proof of erasure. */
export type DeletionCounts = Record<string, number>;

export async function deleteProject(
  ctx: AppContext,
  project: Project,
  actor: string,
): Promise<DeletionCounts> {
  const db = ctx.db.$client;
  const runs = runService(ctx);
  const cards = db.prepare('SELECT id, number FROM cards WHERE project_id = ?').all(project.id) as {
    id: string;
    number: number;
  }[];
  const cardIds = cards.map((c) => c.id);
  const numbers = new Map(cards.map((c) => [c.id, c.number]));

  // Running work stops first, so no runner writes into a project that is being erased.
  const allRuns = chunks(cardIds).flatMap(
    (ids) =>
      db
        .prepare(
          `SELECT id, card_id, attempt, status, workdir FROM runs WHERE card_id IN (${placeholders(ids.length)})`,
        )
        .all(...ids) as {
        id: string;
        card_id: string;
        attempt: number;
        status: Parameters<typeof isFinalStatus>[0];
        workdir: string | null;
      }[],
  );
  for (const run of allRuns) {
    if (isFinalStatus(run.status)) continue;
    try {
      runs.cancel(run.id, actor as Parameters<typeof runs.cancel>[1]);
    } catch {
      // Ended in the meantime.
    }
  }
  const runIds = allRuns.map((r) => r.id);

  const attachments = [
    ...chunks(cardIds).flatMap(
      (ids) =>
        db
          .prepare(`SELECT path FROM attachments WHERE card_id IN (${placeholders(ids.length)})`)
          .all(...ids) as { path: string }[],
    ),
    ...chunks(runIds).flatMap(
      (ids) =>
        db
          .prepare(`SELECT path FROM attachments WHERE run_id IN (${placeholders(ids.length)})`)
          .all(...ids) as { path: string }[],
    ),
  ];
  const tokens = ctx.repos.apiTokens.list().filter((t) => t.project_id === project.id);
  const projectRepos = ctx.repos.projectRepos.listByProject(project.id);
  const otherRepos = ctx.repos.projects
    .list()
    .filter((p) => p.id !== project.id)
    .flatMap((p) => ctx.repos.projectRepos.listByProject(p.id));

  const counts: DeletionCounts = {};
  const count = (table: string, n: number) => {
    counts[table] = (counts[table] ?? 0) + n;
  };
  db.transaction(() => {
    const byChunk = (ids: string[], sql: (marks: string) => string, table: string) => {
      for (const part of chunks(ids)) {
        count(table, db.prepare(sql(placeholders(part.length))).run(...part).changes);
      }
    };
    // The big tables first and in parts; the rest follows by cascade from the project row.
    byChunk(runIds, (m) => `DELETE FROM run_messages WHERE run_id IN (${m})`, 'run_messages');
    byChunk(runIds, (m) => `DELETE FROM run_events WHERE run_id IN (${m})`, 'run_events');
    byChunk(cardIds, (m) => `DELETE FROM card_events WHERE card_id IN (${m})`, 'card_events');
    byChunk(cardIds, (m) => `DELETE FROM card_comments WHERE card_id IN (${m})`, 'card_comments');
    byChunk(runIds, (m) => `DELETE FROM jobs WHERE run_id IN (${m})`, 'jobs');
    byChunk(cardIds, (m) => `DELETE FROM approvals WHERE card_id IN (${m})`, 'approvals');
    byChunk(runIds, (m) => `DELETE FROM attachments WHERE run_id IN (${m})`, 'attachments');
    byChunk(cardIds, (m) => `DELETE FROM attachments WHERE card_id IN (${m})`, 'attachments');
    count(
      'settings',
      db.prepare('DELETE FROM settings WHERE key = ?').run('automation.sentry.' + project.id)
        .changes,
    );
    // Sync state of the issue providers lives in `settings`.
    count(
      'settings',
      db
        .prepare("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'")
        .run(`issue_sync.repo.${project.id.replace(/[\\%_]/g, '\\$&')}.%`).changes,
    );
    byChunk(
      cardIds.map((id) => `issue_sync.${id}`),
      (m) => `DELETE FROM settings WHERE key IN (${m})`,
      'settings',
    );
    // Sync rows go by cascade from the project (links, items, conflicts, link runs); counted first.
    const syncCount = (sql: string) => (db.prepare(sql).get(project.id) as { n: number }).n;
    count('sync_links', syncCount('SELECT count(*) AS n FROM sync_links WHERE project_id = ?'));
    count(
      'sync_items',
      syncCount(
        'SELECT count(*) AS n FROM sync_items WHERE link_id IN (SELECT id FROM sync_links WHERE project_id = ?)',
      ),
    );
    count(
      'sync_conflicts',
      syncCount(
        'SELECT count(*) AS n FROM sync_conflicts WHERE link_id IN (SELECT id FROM sync_links WHERE project_id = ?)',
      ),
    );
    count(
      'sync_outbox',
      syncCount(
        'SELECT count(*) AS n FROM sync_outbox WHERE link_id IN (SELECT id FROM sync_links WHERE project_id = ?)',
      ),
    );
    count(
      'sync_runs',
      syncCount(
        'SELECT count(*) AS n FROM sync_runs WHERE link_id IN (SELECT id FROM sync_links WHERE project_id = ?)',
      ),
    );
    count('runs', runIds.length);
    count('cards', cardIds.length);
    count(
      'memberships',
      (
        db
          .prepare('SELECT count(*) AS n FROM memberships WHERE project_id = ?')
          .get(project.id) as { n: number }
      ).n,
    );
    count('columns', ctx.repos.columns.listByProject(project.id).length);
    count('project_repos', projectRepos.length);
    count('api_tokens', tokens.length);
    db.prepare('DELETE FROM projects WHERE id = ?').run(project.id);
    count('projects', 1);
    ctx.repos.auditLog.create({
      actor,
      action: 'project.deleted',
      target: project.id,
      details: counts,
    });
  })();
  for (const token of tokens) ctx.live.revoke('token', token.id);

  // Files last: the rows are the source of truth, a failure here leaves leftovers, not rows.
  const files = { attachments: 0, plugin_calls: 0, worktrees: 0, mirrors: 0, run_folders: 0 };
  const dataDir = resolve(ctx.config.dataDir);
  for (const { path } of attachments) {
    // `storage/files.ts` stores names relative to the folder; very old rows name the folder.
    const full = path.startsWith('attachments/')
      ? resolve(dataDir, path)
      : storedPath(ctx, { path });
    if (!full?.startsWith(dataDir + sep)) continue;
    await rm(full, { force: true }).then(
      () => (files.attachments += 1),
      () => undefined,
    );
  }
  files.plugin_calls = removeRunCallLogs(dataDir, runIds);
  const purged = await purgeProjectFiles(dataDir, {
    slug: project.slug,
    repos: projectRepos,
    keepRepos: otherRepos,
    runs: allRuns.map((r) => ({
      id: r.id,
      workdir: r.workdir,
      attempt: r.attempt,
      card_number: numbers.get(r.card_id) ?? 0,
    })),
  }).catch(() => ({ worktrees: 0, mirrors: 0, run_folders: 0 }));
  Object.assign(files, purged);
  ctx.repos.auditLog.create({
    actor,
    action: 'project.files_deleted',
    target: project.id,
    details: files,
  });
  return counts;
}
