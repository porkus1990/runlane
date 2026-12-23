/**
 * The real, logged-in `claude` (model haiku, a few cents) against a real server: it asks through
 * `ask_user`, the answer resumes the session and it ends with `report_result`. No repository, so
 * it works in an empty folder. Not in CI:
 * `RUNLANE_REAL_CLAUDE=1 pnpm exec vitest run mcp.real` (old name WERKBANK_REAL_CLAUDE still works)
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { type RunnerAgent } from '@runlane/runner-core';
import { createClaudeCodeExecutor } from '@runlane/runner-core/executors/claude-code';
import { readEnv } from './env.ts';
import { startEmbeddedRunner } from './runners/embedded.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

test.skipIf(readEnv(process.env, 'REAL_CLAUDE') !== '1')(
  'claude asks, is resumed with the answer and reports the result',
  { timeout: 240_000 },
  async () => {
    const data = await mkdtemp(join(tmpdir(), 'wb-mcp-real-'));
    const app = await createTestApp({ RUNLANE_DATA: data });
    let runner: RunnerAgent | undefined;
    try {
      await app.listen({ port: 0, host: '127.0.0.1' });
      const cookies = await loginOwner(app);
      const post = async (url: string, payload: object) =>
        (await app.inject({ method: 'POST', url, cookies, payload })).json();
      const { columns } = await post('/api/projects', { slug: 'demo', name: 'Demo' });
      runner = await startEmbeddedRunner(app, {
        executors: [createClaudeCodeExecutor()],
        log: () => {},
      });
      const { card } = await post('/api/projects/demo/cards', {
        column_id: columns[0].id,
        title: 'Test der Runlane-Werkzeuge',
        body:
          'Dies ist ein Test in einem leeren Ordner. Ändere keine Dateien. Frage zuerst mit ' +
          'ask_user nach meiner Lieblingsfarbe. Sobald du die Antwort hast, rufe report_result ' +
          'auf; die Zusammenfassung ist genau: Farbe: <Antwort>',
        kind: 'research',
        agent_config: { model: 'haiku', max_cost_usd: 0.3, max_runtime_min: 3 },
      });
      await post(`/api/cards/${card.id}/runs`, {});
      const runs = () => app.ctx.repos.runs.listByCard(card.id);
      const poll = { timeout: 100_000, interval: 500 };
      await expect
        .poll(() => !!runs()[0] && !app.ctx.repos.jobs.findByRun(runs()[0]!.id), poll)
        .toBe(true);
      expect(runs()[0]!.status).toBe('needs_input');

      await post(`/api/runs/${runs()[0]!.id}/input`, { text: 'Türkis' });
      await expect.poll(() => runs()[1]?.status, poll).toBe('succeeded');
      expect(runs()[1]!.result?.summary).toContain('Türkis');
      const events = app.ctx.repos.runEvents.listByRun(runs()[1]!.id);
      expect(JSON.stringify(events)).toContain('mcp__werkbank__report_result');
    } finally {
      await runner?.stop();
      await app.close();
      await rm(data, { recursive: true, force: true });
    }
  },
);
