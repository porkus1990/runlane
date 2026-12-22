// Local diagnostic only. No live credentials, repository, runner or external requests.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import assert from 'node:assert/strict';
const use = (path) => import(pathToFileURL(resolve(import.meta.dirname, '..', path)).href);
const compact = process.argv[2] !== '--legacy';
const { buildApp } = await use('apps/server/src/app.ts');
const { loadConfig } = await use('apps/server/src/config.ts');
const { loginOwner, OWNER } = await use('apps/server/src/testing/app.ts');
const { openDatabase } = await use('packages/db/src/database.ts');
const ms = (n) => +n.toFixed(2);
const pct = (xs, p) => ms([...xs].sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1]);
async function scenario(numProjects, size) {
  const root = mkdtempSync(join(tmpdir(), 'runlane-architecture-'));
  const config = loadConfig({
    WERKBANK_DATA: root,
    WERKBANK_LOG_LEVEL: 'silent',
    WERKBANK_MASTER_KEY: randomBytes(32).toString('base64'),
    WERKBANK_OWNER_EMAIL: OWNER.email,
    WERKBANK_OWNER_PASSWORD: OWNER.password,
    WERKBANK_BACKUP: '0',
    WERKBANK_EMBEDDED_RUNNER: '0',
    WERKBANK_WEB_DIST: join(root, 'absent'),
  });
  const db = openDatabase(join(root, 'werkbank.db'));
  const app = await buildApp({
    config,
    db,
    fetcher: async () => {
      throw new Error('Offline test');
    },
  });
  try {
    await app.ready();
    const cookies = await loginOwner(app);
    async function api(method, path, payload) {
      const res = await app.inject({
        method,
        url: '/api/' + path,
        cookies,
        ...(payload ? { payload } : {}),
      });
      if (res.statusCode >= 300)
        throw new Error(path + ' ' + res.statusCode + ' ' + res.body.slice(0, 170));
      return res;
    }
    const lists = [];
    for (let i = 0; i < numProjects; i++) {
      const slug = 'projekt-' + String.fromCharCode(i + 97);
      const { columns } = (await api('POST', 'projects', { name: 'Demo ' + i, slug })).json();
      const ids = [];
      for (let j = 0; j < size; j++) {
        const { card } = (
          await api('POST', 'projects/' + slug + '/cards', {
            title: 'Fahrzeit in der Ergebnisliste anzeigen ' + j,
            body: 'Die Ankunftszeit gut lesbar darstellen. '.repeat(5),
            column_id: columns[0].id,
          })
        ).json();
        ids.push(card.id);
      }
      lists.push({ slug, ids });
    }
    const w = (await api('GET', 'workspace')).json();
    assert.equal(w.cards.length, size * numProjects);
    // Keep the original operation mix. Count all HTTP page requests independently.
    const run = async (clients, round, n) => {
      let httpRequests = 0;
      async function loadList(path) {
        if (!compact) {
          httpRequests++;
          return (await api('GET', path)).rawPayload.length;
        }
        let length = 0,
          offset = 0;
        do {
          const page = await api('GET', path + '?view=compact&limit=1000&offset=' + offset);
          httpRequests++;
          length += page.rawPayload.length;
          offset = page.json().next;
        } while (offset != null);
        return length;
      }
      const samples = [],
        each = { workspace: [], board: [], change: [] },
        bytes = {};
      const start = performance.now();
      await Promise.all(
        Array.from({ length: clients }, async (_, c) => {
          const { slug, ids } = lists[c % numProjects];
          let last;
          for (let j = 0; j < n / clients; j++) {
            await setImmediate();
            const key = ['workspace', 'board', 'change', 'board', 'workspace'][(j + c) % 5];
            const title = 'Ergebnisliste ' + round + ' / ' + clients + ' / ' + c + ' / ' + j;
            const t = performance.now();
            if (key === 'change') {
              httpRequests++;
              const res = await api('PATCH', 'cards/' + ids[c], { title });
              bytes[key] = res.rawPayload.length;
              last = title;
              assert.equal(res.json().card.title, last);
            } else {
              bytes[key] = await loadList(
                key === 'workspace' ? 'workspace' : 'projects/' + slug + '/board',
              );
            }
            const latency = performance.now() - t;
            each[key].push(latency);
            samples.push(latency);
          }
          if (last) assert.equal(app.ctx.repos.cards.get(ids[c]).title, last);
        }),
      );
      return {
        numProjects,
        size,
        clients,
        round,
        compact,
        operations: samples.length,
        httpRequests,
        ms: ms(performance.now() - start),
        p50: pct(samples, 0.5),
        p95: pct(samples, 0.95),
        p95by: Object.fromEntries(Object.entries(each).map(([k, x]) => [k, pct(x, 0.95)])),
        bytes,
      };
    };
    await run(10, -1, 50);
    for (let round = 1; round <= 3; round++)
      for (const slots of round === 2 ? [10, 1] : [1, 10]) {
        console.log(JSON.stringify(await run(slots, round, 200)));
      }
  } finally {
    await app.close();
    db.$client.close();
    rmSync(root, { recursive: true, force: true });
  }
}
for (const [projects, size] of [
  [1, 100],
  [10, 100],
  [1, 1000],
])
  await scenario(projects, size);
