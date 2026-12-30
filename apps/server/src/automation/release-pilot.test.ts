import { commission, revision, previous, merged } from '../testing/quality.ts';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { listenAdapter } from './quality-socket.ts';
import { listenReleaseWorker } from './release-worker.ts';
import { processRelease, releaseBlocked } from './release.ts';
import { task, type Task } from './release-protocol.ts';

const artifact = 'f'.repeat(64),
  priorArtifact = '0'.repeat(64);
let h: RunHarness;
const servers: Array<() => Promise<void>> = [];
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  vi.useRealTimers();
  for (const close of servers.splice(0).reverse()) await close();
  await h?.close();
});

test.each([false, true])(
  'RA46 explicit order through protected integration and measured rollout (regression=%s)',
  async (regressed) => {
    const { ctx, repo, project, card, run, policy, provider, git, current, check, verdict } =
      await commission(h);
    const evidence = join(h.box.root, 'in'),
      requests = join(h.box.root, 'out'),
      merge = join(h.box.root, 'merge'),
      data = ctx.config.dataDir;
    for (const dir of [evidence, requests, merge]) await mkdir(dir, { mode: 0o700 });
    Object.assign(ctx.config, {
      releaseWorker: true,
      releaseEvidenceDir: evidence,
      releaseRequestDir: requests,
      protectedMergeDir: merge,
    });
    let certified = false;
    const merges: unknown[] = [];
    const capability = 'exact-local-single-use-proof';
    const target = {
      protocol: 'runlane.merge-cas.v1',
      project: project.id,
      repository: repo.id,
      owner: repo.owner,
      name: repo.name,
      number: 1,
      head: revision,
      branch: 'main',
      base: previous,
    };
    servers.push(
      await listenAdapter(merge, data, repo.id + '.sock', async (path, body) => {
        if (path === '/v1/check')
          return {
            target: body,
            ticket: capability,
            protected: true,
            atomic: certified,
            authorized: true,
          };
        const activation = body as { target: unknown; ticket: string };
        if (
          path !== '/v1/merge' ||
          !certified ||
          activation.ticket !== capability ||
          !same(activation.target, target) ||
          provider.pulls[0]!.state !== 'open'
        )
          throw Error('rejected');
        merges.push(body);
        provider.merge(1);
        throw Error('ack lost after successful merge');
      }),
    );
    await git.sync();
    expect(verdict().reason).toBe('merge_forbidden');
    certified = true;
    await git.sync();
    expect(verdict()).toMatchObject({ action: 'merge' });
    check();
    check();
    await vi.waitFor(() => expect(current().pr?.state).toBe('merged'), { timeout: 5000 });
    expect(merges).toHaveLength(1);
    expect(verdict().reason).toBe('release_missing');
    const base = Date.now();
    const at = (min: number) => new Date(base + min * 60_000).toISOString();
    const jump = (min: number) => vi.setSystemTime(new Date(at(min)));
    const approved = {
      project: project.id,
      repository: repo.id,
      card: card.id,
      run: run.id,
      policy_version: policy.version,
      branch: 'main',
      migration: 'none',
      revision: merged,
      artifact,
      previous,
      expires_at: at(120),
    };
    const write = (stage: string, value: object) =>
      writeFile(join(evidence, run.id + '.' + stage + '.json'), JSON.stringify(value), {
        mode: 0o600,
      });
    const deliveries: Task[] = [];
    for (const stage of ['staging', 'production']) {
      let live = {
        operation: null as string | null,
        revision: previous,
        artifact: priorArtifact,
        deployed_at: at(-60),
      };
      let prior = 'd'.repeat(40);
      servers.push(
        await listenAdapter(
          requests,
          data,
          project.id + '.' + stage + '.sock',
          async (path, input) => {
            if (path === '/v1/state') {
              const regression = regressed && stage === 'production' && live.revision === merged;
              return {
                operation: live.operation,
                observation: {
                  ...{
                    revision: live.revision,
                    artifact: live.artifact,
                    previous: prior,
                    deployed_at: live.deployed_at,
                  },
                  observed_until: new Date().toISOString(),
                  requests: 1000,
                  errors: 1,
                  smoke_passed: true,
                  baseline_rate: 0.001,
                },
                ...(regression ? { regression: { revision: merged, observed_at: at(33) } } : {}),
              };
            }
            const command = input as { request: unknown; expected: unknown };
            const r = task.parse(command.request);
            if (
              path !== '/v1/apply' ||
              !same(command.expected, live) ||
              r.previous !== live.revision
            )
              throw Error('CAS failed');
            deliveries.push(r);
            prior = live.revision;
            live = {
              operation: r.operation,
              revision: r.revision,
              artifact: r.artifact,
              deployed_at: new Date().toISOString(),
            };
            throw Error('connection lost after activation');
          },
        ),
      );
    }
    const paths = { requests, data, evidence };
    servers.push(await listenReleaseWorker(paths));
    const reconcile = () => processRelease(ctx, current(), run, policy);
    // The real server sweep is active. It may win a reservation while its socket
    // request is still in flight. Observe the durable result, not a call's return.
    const observed = async (check: () => void) =>
      vi.waitFor(
        async () => {
          await reconcile();
          check();
        },
        { timeout: 10_000, interval: 100 },
      );
    jump(1);
    await write('staging', { ...approved, stage: 'staging', authorized_at: at(1) });
    check();
    await vi.waitFor(() => expect(deliveries.map((r) => r.stage)).toEqual(['staging']), {
      timeout: 5000,
    });
    await servers.pop()!(); // Lose all in-memory worker state after the first write.
    servers.push(await listenReleaseWorker(paths));
    jump(21);
    await observed(() =>
      expect(ctx.repos.automation.operation('release:' + run.id + ':staging')?.state).toBe(
        'confirmed',
      ),
    );
    const staging = JSON.parse(
      await readFile(join(evidence, run.id + '.staging-observed.json'), 'utf8'),
    );
    jump(25);
    await write('production', { ...approved, stage: 'production', authorized_at: at(25), staging });
    await reconcile();
    // No preauthorized reverse target yet.
    expect(deliveries).toHaveLength(1);
    await write('rollback', {
      ...approved,
      stage: 'rollback',
      authorized_at: at(24),
      revision: previous,
      previous: merged,
      artifact: priorArtifact,
    });
    await Promise.all([reconcile(), reconcile()]);
    await observed(() => expect(deliveries.map((r) => r.stage)).toEqual(['staging', 'production']));
    jump(45);
    await reconcile();
    await reconcile();
    if (regressed) {
      await observed(() => expect(verdict().reason).toBe('release_unhealthy'));
      expect(releaseBlocked(ctx, project.id)).toBe(true);
      await observed(() =>
        expect(deliveries.map((r) => r.stage)).toEqual(['staging', 'production', 'rollback']),
      );
      expect(deliveries.at(-1)).toMatchObject({ revision: previous, artifact: priorArtifact });
      jump(65);
      await reconcile();
      await reconcile();
      await observed(() =>
        expect(h.events(card.id).filter((e) => e.payload.verdict === 'rolled_back')).toHaveLength(
          1,
        ),
      );
      expect(verdict().action).toBe('decision');
      expect(h.columnOf(card.id)).not.toBe('Erledigt');
      const incidents = ctx.repos.cards
        .listByProject(project.id)
        .filter((c) => c.external_ref?.type === 'release_incident');
      expect(incidents).toHaveLength(1);
      expect(h.comments(incidents[0]!.id).join('')).toContain(previous);
      expect(ctx.repos.cardComments.listByCard(incidents[0]!.id)).toContainEqual(
        expect.objectContaining({
          code: 'release.rollback_verified',
          params: { revision: previous },
        }),
      );
    } else {
      expect(deliveries.map((r) => r.stage)).toEqual(['staging', 'production']);
      await observed(() => expect(verdict()).toEqual({ action: 'done', reason: 'released' }));
      check();
      expect(ctx.repos.automation.byCard(card.id)?.intent.state).toBe('done');
      expect(h.columnOf(card.id)).toBe('Erledigt');
    }
    expect(merges).toHaveLength(1);
    expect(h.runsOf(card.id)).toHaveLength(1);
    expect(h.events(card.id).filter((e) => e.type === 'review_result')).toHaveLength(1);
    expect(
      h.events(card.id).filter((e) => e.type === 'moved' && e.actor.startsWith('user:')),
    ).toHaveLength(0);
  },
  45_000,
);
