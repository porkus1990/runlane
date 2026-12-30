import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { newId } from '@runlane/db';
import { expect, test, vi } from 'vitest';
import { releaseWorker } from './release-worker.ts';
import { requestFor, sample, task, type Approval, type Task } from './release-protocol.ts';

const old = '1'.repeat(40),
  next = '2'.repeat(40),
  artifact = '3'.repeat(64),
  oldArtifact = '4'.repeat(64);
const start = Date.now();
const at = (m: number) => new Date(start + m * 60_000).toISOString();
const jump = (m: number) => vi.setSystemTime(new Date(at(m)));

test('RA41 100 release cycles across lost tickets, stale grants, reservation races, lost effects and rollbacks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ra41-'));
  const paths = {
    evidence: join(root, 'in'),
    requests: join(root, 'out'),
    data: join(root, 'data'),
  };
  try {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const dir of [paths.evidence, paths.requests]) await mkdir(dir, { mode: 0o700 });
    const project = newId(),
      repository = newId();
    for (let trial = 0; trial < 100; trial++) {
      jump(0);
      const id = {
        project,
        repository,
        card: newId(),
        run: newId(),
        policy_version: 1,
        branch: 'main',
        migration: 'none' as const,
      };
      const active = {
        revision: old,
        artifact: oldArtifact,
        deployed_at: at(-60),
        operation: null as string | null,
      };
      const env = { staging: { ...active }, production: { ...active } };
      let disconnect = false;
      let missing = false;
      let redStaging = false;
      let crash = false;
      const attempts: string[] = [];
      const applied: string[] = [];
      const service = async (name: string, path: string, message: object) => {
        const live = name.endsWith('.staging.sock') ? env.staging : env.production;
        if (path === '/v1/state') {
          if (disconnect) throw Error('offline after delivery');
          return {
            operation: live.operation,
            observation: {
              revision: live.revision,
              artifact: live.artifact,
              previous: live.revision === old ? next : old,
              deployed_at: live.deployed_at,
              observed_until: new Date().toISOString(),
              requests: missing ? 0 : 1000,
              errors: live === env.production && live.revision === next ? 20 : 1,
              smoke_passed: live !== env.staging || !redStaging,
              baseline_rate: 0.001,
            },
          };
        }
        const input = message as { request: unknown; expected: unknown };
        const request = task.parse(input.request);
        attempts.push(request.stage);
        if (crash || !same(live, input.expected)) throw Error('before application');
        applied.push(request.stage);
        Object.assign(live, {
          operation: request.operation,
          revision: request.revision,
          artifact: request.artifact,
          deployed_at: new Date().toISOString(),
        });
        disconnect = true;
        throw Error('after application');
      };
      const restart = () => releaseWorker(paths, service);
      const write = (dir: string, file: string, value: object) =>
        writeFile(join(dir, file), JSON.stringify(value), { mode: 0o600 });
      const publish = async (g: Approval) => {
        const request = requestFor(g);
        const file = g.run + '.' + g.stage + '.json';
        await write(paths.evidence, file, g);
        await write(paths.requests, file, request);
        return request;
      };
      const grant = {
        ...id,
        revision: next,
        previous: old,
        artifact,
        authorized_at: at(0),
        expires_at: at(120),
      };
      const staging = { ...grant, stage: 'staging' as const };
      const blocked = await publish({ ...staging, migration: 'irreversible' });
      await expect(restart()('/v1/inspect', blocked)).rejects.toThrow();
      const stage = await publish(staging);
      missing = true;
      await expect(restart()('/v1/inspect', stage)).rejects.toThrow();
      missing = false;
      const approval = async (worker: ReturnType<typeof restart>, request: Task) => {
        const state = await worker('/v1/inspect', request);
        if (state.state !== 'prepared') throw Error('missing local preflight');
        return { request, ticket: state.ticket };
      };
      // A lost preflight or a revoked grant cannot activate the target.
      const ticket = await approval(restart(), stage);
      await expect(restart()('/v1/commit', ticket)).rejects.toThrow();
      const held = restart();
      const pending = await approval(held, stage);
      await write(paths.evidence, id.run + '.staging.json', {
        ...staging,
        previous: 'd'.repeat(40),
      });
      await expect(held('/v1/commit', pending)).rejects.toThrow();
      expect(attempts).toEqual([]);
      await publish(staging);
      const race = async (request: Task, after: number) => {
        const worker = restart();
        const [one, two] = await Promise.all([
          approval(worker, request),
          approval(worker, request),
        ]);
        const outcomes = await Promise.allSettled([
          worker('/v1/commit', one),
          worker('/v1/commit', two),
          worker('/v1/commit', one),
        ]);
        // One writer lost its response, the duplicate activations were refused.
        expect(outcomes.every((o) => o.status === 'rejected')).toBe(true);
        disconnect = false;
        expect((await restart()('/v1/inspect', request)).state).toBe('pending');
        jump(after);
        expect((await restart()('/v1/inspect', request)).state).toBe('observed');
      };
      // Death after the reservation but before target mutation must halt, even after restart.
      const uncertain = await publish({ ...staging, run: newId() });
      const early = restart();
      crash = true;
      const lost = await approval(early, uncertain);
      expect((await early('/v1/commit', lost)).state).toBe('pending');
      crash = false;
      expect((await restart()('/v1/inspect', uncertain)).state).toBe('pending');
      expect(applied).toEqual([]);
      await race(stage, 20);
      const observed = sample.parse(
        JSON.parse(await readFile(join(paths.evidence, id.run + '.staging-observed.json'), 'utf8')),
      );
      const production = {
        ...grant,
        stage: 'production' as const,
        staging: observed,
        authorized_at: at(21),
      };
      jump(22);
      const taskProd = await publish(production);
      await expect(restart()('/v1/inspect', taskProd)).rejects.toThrow();
      const reverse = {
        ...grant,
        stage: 'rollback' as const,
        revision: old,
        previous: next,
        artifact: oldArtifact,
        authorized_at: at(21),
      };
      const rollbackRequest = await publish(reverse);
      await expect(restart()('/v1/inspect', rollbackRequest)).rejects.toThrow();
      redStaging = true;
      await expect(restart()('/v1/inspect', taskProd)).rejects.toThrow();
      redStaging = false;
      await race(taskProd, 43);
      const changed = await publish({ ...reverse, artifact: '9'.repeat(64) });
      await expect(restart()('/v1/inspect', changed)).rejects.toThrow();
      await publish(reverse);
      await race(rollbackRequest, 65);
      expect(env.production).toMatchObject({ revision: old, artifact: oldArtifact });
      expect(applied).toEqual(['staging', 'production', 'rollback']);
      expect(attempts).toEqual(['staging', 'staging', 'production', 'rollback']);
    }
  } finally {
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
