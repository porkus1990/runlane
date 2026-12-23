#!/usr/bin/env node
/**
 * Diagnostic tool: runs the `git-files` connector with a profile against a LOCAL git repository and reports the
 * structure of what it finds. Read-only: it only imports (listBoards + pull), never pushes. The mirror lives in a
 * temporary folder that is removed at the end. The report holds counts and reasons only, never card contents.
 *
 *   node scripts/check-git-files-profile.mjs <path-to-local-repo> [--preset personal-cockpit] [--branch main]
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const repoPath = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!repoPath) {
  process.stderr.write(
    'usage: check-git-files-profile.mjs <local-repo> [--preset name] [--branch name]\n',
  );
  process.exit(2);
}
const preset = flag('preset', 'personal-cockpit');
const branch = flag('branch', 'main');

const base = new URL('../apps/server/src/sync/connectors/git-files/', import.meta.url);
const load = (file) => import(pathToFileURL(new URL(file, base).pathname).href);
const { applyPreset, gitFilesConfigSchema } = await load('config.ts');
const { createGitFilesConnector } = await load('connector.ts');
const { GitCliRemote } = await load('git-cli.ts');
const { parseDocument, boardColumns } = await load('document.ts');

const work = mkdtempSync(join(tmpdir(), 'git-files-check-'));
const config = gitFilesConfigSchema.parse(
  applyPreset({
    repository: { provider: 'github', owner: 'local', name: 'check' },
    preset,
    branch,
    writeMode: 'direct',
  }),
);
const remote = new GitCliRemote({
  url: `file://${resolve(repoPath)}`,
  token: null,
  mirrorDir: join(work, 'mirror.git'),
  pullRequests: {
    findPullRequest: () => Promise.reject(new Error('read-only check')),
    openPullRequest: () => Promise.reject(new Error('read-only check')),
  },
  repo: { owner: 'local', name: 'check' },
});
const connector = createGitFilesConnector(
  { remote: () => remote },
  {
    repository: { provider: 'github', owner: 'local', name: 'check' },
    preset,
    branch,
    writeMode: 'direct',
  },
);
const ctx = () => ({
  fetch: () => Promise.reject(new Error('no network')),
  credentials: { token: 'local-check-placeholder' },
  logger: { debug() {}, info() {}, warn() {}, error() {} },
  now: () => new Date(),
  signal: new AbortController().signal,
});

const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const roles = new Map();
const kinds = new Map();
const problems = new Map();
const report = [];
let invalid = 0;

try {
  // Same walk as the engine: list boards (paged), then pull every board (paged).
  const boards = [];
  let cursor = null;
  do {
    const page = await connector.listBoards({ cursor }, ctx());
    boards.push(...page.boards);
    cursor = page.nextCursor;
  } while (cursor);

  const signal = new AbortController().signal;
  const tip = await remote.fetchBranch(branch, 'pull', signal);
  const files = tip ? await remote.listFiles(tip.commit, '', signal) : [];

  for (const board of boards) {
    const row = {
      board: board.boardId,
      columns: board.columns?.length ?? null,
      fileCards: null,
      items: 0,
      error: null,
    };
    try {
      const file = files.find((f) => f.path === board.boardId);
      const text = file
        ? (await remote.readBlobs([file.blob], 8 * 1024 * 1024, signal)).get(file.blob)
        : undefined;
      if (text !== undefined) {
        const doc = parseDocument(text);
        const list = doc.root[config.mapping.cards.replace(/\[\]$/, '')];
        row.fileCards = Array.isArray(list) ? list.length : null;
        const known = new Set((boardColumns(doc, config) ?? []).map((c) => c.id));
        const unknown = (Array.isArray(list) ? list : []).filter(
          (c) => c && typeof c === 'object' && !known.has(String(c[config.mapping.cardColumn])),
        ).length;
        if (unknown) bump(problems, 'card in a column that does not exist', unknown);
      }
      let pageCursor = null;
      do {
        const page = await connector.pull(
          { boardId: board.boardId, cursor: pageCursor, since: null },
          ctx(),
        );
        for (const item of page.items) {
          if (item.version === 'removed') continue;
          row.items += 1;
          bump(roles, String(item.fields.role ?? '(none)'));
          bump(kinds, String(item.fields.kind ?? '(none)'));
          if (typeof item.fields.title !== 'string' || !item.fields.title.trim())
            bump(problems, 'card without a title');
        }
        pageCursor = page.nextCursor;
      } while (pageCursor);
      if (row.fileCards !== null && row.fileCards !== row.items)
        bump(problems, 'cards in the file that did not arrive', row.fileCards - row.items);
    } catch (error) {
      invalid += 1;
      row.error = error?.message ?? String(error);
    }
    report.push(row);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

const show = (map) => Object.fromEntries([...map].sort());
process.stdout.write(
  `${JSON.stringify(
    {
      preset,
      boards: report.length,
      invalidBoards: invalid,
      cards: report.reduce((n, r) => n + r.items, 0),
      perBoard: report.map((r, i) => ({
        n: i + 1,
        columns: r.columns,
        fileCards: r.fileCards,
        imported: r.items,
        error: r.error,
      })),
      roles: show(roles),
      kinds: show(kinds),
      problems: show(problems),
    },
    null,
    2,
  )}\n`,
);
