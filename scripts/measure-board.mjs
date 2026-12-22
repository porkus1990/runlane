/** Offline, isolated: compare both generations against the same SQLite rows. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTestApp, loginOwner } from '../apps/server/src/testing/app.ts';
import { unpackWork, attention } from '../packages/shared/src/workspace.ts';

const dir = await mkdtemp(join(tmpdir(), 'runlane-board-'));
const app = await createTestApp(
  { WERKBANK_DATA: dir, WERKBANK_BACKUP: '0' },
  undefined,
  async () => {
    throw new Error('Offline');
  },
);
try {
  const cookies = await loginOwner(app);
  async function api(url, payload) {
    const r = await app.inject({
      method: payload ? 'POST' : 'GET',
      url: '/api/' + url,
      cookies,
      ...(payload ? { payload } : {}),
    });
    assert.equal(r.statusCode, payload ? 201 : 200, r.body.slice(0, 120));
    return { data: r.json(), bytes: r.rawPayload.length };
  }
  const { project, columns } = (await api('projects', { slug: 'projekt-a', name: 'Demo 0' })).data;
  const { repos, db } = app.ctx;
  let made = 0;
  for (const n of [100, 1000, 10000]) {
    db.$client.transaction(() => {
      while (made < n) {
        const i = made++;
        const card = repos.cards.create({
          project_id: project.id,
          title: 'Fahrzeit in der Ergebnisliste anzeigen ' + i,
          body: 'Die Ankunftszeit gut lesbar darstellen. '.repeat(5),
          column_id: columns[0].id,
        });
        if (i < 520)
          repos.runs.create({
            card_id: card.id,
            status: 'succeeded',
            attempt: 1,
            executor: 'fake',
            prompt: 'private',
          });
      }
    })();
    async function pages(path, key) {
      let bytes = 0,
        offset = 0;
      const rows = [];
      const start = performance.now();
      do {
        const page = await api(path + '&offset=' + offset);
        bytes += page.bytes;
        rows.push(...page.data[key]);
        offset = page.data.next;
      } while (offset != null);
      return { bytes, rows, ms: Math.round(performance.now() - start) };
    }
    const board = await api('projects/projekt-a/board');
    const compact = await pages('projects/projekt-a/board?view=compact&limit=1000', 'cards');
    const workspace = await api('workspace');
    const list = await pages('workspace?view=compact&limit=1000', 'rows');
    const totals = await api('workspace?view=counts');
    // No jobs or attention items in this fixture. A home visit must not grow
    // with the number of quiet cards, even when the board spans many pages.
    const overview = await api('workspace?view=overview');
    assert.deepEqual(overview.data, { rows: [] });
    assert.equal(totals.data.count, workspace.data.cards.filter(attention).length);
    assert.deepEqual(
      board.data.cards.map((c) => c.id),
      compact.rows.map((c) => c.id),
    );
    assert.deepEqual(workspace.data.cards, list.rows.map(unpackWork));
    assert.equal(compact.rows.length, n);
    assert.equal(
      (await api('projects/projekt-a/cards?view=ids&q=Ankunftszeit')).data.ids.length,
      n,
    );
    assert.equal(
      (await pages('runs?view=board&project_id=' + project.id, 'runs')).rows.length,
      Math.min(n, 520),
    );
    assert.ok(compact.rows.every((c) => !('body' in c || 'agent_config' in c)));
    const old = board.bytes + workspace.bytes;
    const current = compact.bytes + list.bytes + totals.bytes;
    console.log(
      JSON.stringify({
        n,
        old,
        current,
        savedPct: +(100 - (100 * current) / old).toFixed(2),
        board: compact.bytes,
        workspace: list.bytes,
        boardMs: compact.ms,
        workspaceMs: list.ms,
        counts: totals.bytes,
        overview: overview.bytes,
      }),
    );
    if (n === 1000) assert.ok(current <= old / 2);
  }
} finally {
  await app.close();
  await rm(dir, { recursive: true, force: true });
}
