/** A separate, unprivileged process. It receives no Runlane database, API keys or
 * shell instructions. The only possible deployments target two operator-owned Unix
 * sockets per approved project. A grant and an idempotency record bind every write. */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { readEnv } from '../env.ts';
import { listenAdapter, postAdapter } from './quality-socket.ts';
import { privateDir, publishOnce, readOptional, readPrivate } from './release-io.ts';
import {
  grant,
  invalid,
  releaseDecision,
  releaseReceipt,
  requestFor,
  rollback,
  sample,
  scope,
  task,
  unhealthy,
  validGrant,
  type Task,
  type WorkerReply,
} from './release-protocol.ts';

type Paths = { evidence: string; requests: string; data: string };
const remote = z.strictObject({
  operation: z.string().min(1).max(128).nullable(),
  observation: sample,
  regression: releaseReceipt.shape.regression,
});
type Remote = z.infer<typeof remote>;
const record = z.strictObject({
  request: task,
  baseline: remote,
  created_at: z.iso.datetime(),
  approval: z.union([grant, rollback]),
  return_to: rollback.optional(),
});
type RecordEntry = z.infer<typeof record>;
const activation = z.strictObject({ ticket: z.uuid(), request: task });
const failed = () => new Error('Release evidence or permission missing');
const pending = { state: 'pending' } as const;
const file = (r: Task) => r.run + '.' + r.stage + '.json';
const marker = (r: Task) => r.run + '.' + r.stage + '.reserved.json';
const measured = (s: Remote['observation']) => {
  const age = Date.now() - Date.parse(s.observed_until);
  return age >= 0 && age < 86_400_000 && !invalid(s);
};
const incident = (r: Remote) => {
  const { regression: g, observation: s } = r;
  return (
    !!g &&
    g.revision === s.revision &&
    Date.parse(g.observed_at) >= Date.parse(s.deployed_at) &&
    Date.parse(g.observed_at) <= Date.parse(s.observed_until)
  );
};

type Transport = (name: string, path: string, message: object) => Promise<unknown>;

/** A ticket is ephemeral. Losing it is safe because the host is queried again.
 * A reservation is durable. Losing the response after reserving never repeats a write. */
export function releaseWorker(
  paths: Paths,
  transport: Transport = (name, path, msg) =>
    postAdapter(paths.requests, paths.data, name, path, msg),
) {
  const { evidence, requests, data } = paths;
  const permitted = () =>
    evidence !== requests && privateDir(evidence, data) && privateDir(requests, data);
  const tickets = new Map<string, { entry: RecordEntry; until: number }>();
  const target = (r: Task) =>
    r.project + '.' + (r.stage === 'staging' ? 'staging' : 'production') + '.sock';

  async function readApproval(r: Task, baseline: Remote): Promise<RecordEntry> {
    if (
      !validGrant(r) ||
      !measured(baseline.observation) ||
      baseline.observation.revision !== r.previous ||
      baseline.operation === r.operation ||
      baseline.observation.artifact === r.artifact ||
      r.migration !== 'none'
    )
      throw failed();
    const approval = (r.stage === 'rollback' ? rollback : grant).parse(
      await readPrivate(evidence, file(r)),
    );
    if (
      !same(requestFor(approval), r) ||
      !same(task.parse(await readPrivate(requests, file(r))), r)
    )
      throw failed();
    const entry: RecordEntry = {
      request: r,
      baseline,
      approval,
      created_at: new Date().toISOString(),
    };
    if (approval.stage === 'rollback') {
      // Rollback must have been authorized and pinned to a healthy release BEFORE production.
      const previous = record.parse(
        await readPrivate(requests, r.run + '.production.reserved.json'),
      );
      const receipt = releaseReceipt.parse(await readPrivate(evidence, r.run + '.json'));
      if (
        !same(previous.return_to, approval) ||
        !same(scope(approval), scope(receipt)) ||
        previous.request.operation !== baseline.operation ||
        previous.request.revision !== r.previous ||
        previous.request.artifact !== baseline.observation.artifact ||
        previous.baseline.observation.revision !== r.revision ||
        previous.baseline.observation.artifact !== r.artifact ||
        unhealthy(previous.baseline.observation) ||
        receipt.production.deployed_at !== baseline.observation.deployed_at ||
        receipt.production.artifact !== baseline.observation.artifact ||
        releaseDecision(receipt, r.previous) !== 'offer_rollback' ||
        (!unhealthy(baseline.observation) && !incident(baseline))
      )
        throw failed();
      return entry;
    }
    if (unhealthy(baseline.observation) || incident(baseline)) throw failed();
    if (approval.stage === 'staging') {
      if (approval.staging) throw failed();
      return entry;
    }
    const observed = sample.parse(await readPrivate(evidence, r.run + '.staging-observed.json'));
    const staging = record.parse(await readPrivate(requests, r.run + '.staging.reserved.json'));
    if (
      !same(scope(staging.request), scope(r)) ||
      staging.request.stage !== 'staging' ||
      staging.request.artifact !== r.artifact ||
      staging.request.revision !== r.revision ||
      staging.request.previous !== observed.previous ||
      !same(approval.staging, observed) ||
      !measured(observed) ||
      unhealthy(observed) ||
      observed.revision !== r.revision ||
      observed.artifact !== r.artifact ||
      Date.parse(observed.observed_until) > Date.parse(approval.authorized_at)
    )
      throw failed();
    const current = remote.parse(
      await transport(target(staging.request), '/v1/state', staging.request),
    );
    if (
      current.operation !== staging.request.operation ||
      current.observation.revision !== r.revision ||
      current.observation.artifact !== r.artifact ||
      current.observation.deployed_at !== observed.deployed_at ||
      Date.parse(current.observation.observed_until) < Date.parse(observed.observed_until) ||
      !measured(current.observation) ||
      unhealthy({ ...current.observation, baseline_rate: observed.baseline_rate }) ||
      incident(current)
    )
      throw failed();
    // An automatic production change is allowed only with a tested reverse target.
    const restore = rollback.parse(await readPrivate(evidence, r.run + '.rollback.json'));
    if (
      !same(scope(restore), scope(r)) ||
      !validGrant(restore) ||
      Date.parse(restore.authorized_at) > Date.parse(approval.authorized_at) ||
      restore.previous !== r.revision ||
      restore.revision !== r.previous ||
      restore.artifact !== baseline.observation.artifact
    )
      throw failed();
    entry.return_to = restore;
    return entry;
  }

  async function observe(entry: RecordEntry, actual: Remote): Promise<WorkerReply> {
    const r = entry.request,
      s = actual.observation;
    if (
      actual.operation !== r.operation ||
      s.revision !== r.revision ||
      s.artifact !== r.artifact ||
      s.previous !== r.previous ||
      Date.parse(s.deployed_at) < Date.parse(entry.created_at) ||
      Date.parse(s.deployed_at) >= Date.parse(r.expires_at) ||
      !measured(s)
    )
      return pending;
    // Compare against the measured previous release, not a threshold in the new artifact.
    const prior = entry.baseline.observation;
    const observation = { ...s, baseline_rate: prior.errors / prior.requests };
    if (r.stage === 'production') {
      if (entry.approval.stage !== 'production') throw failed();
      const receipt = releaseReceipt.parse({
        ...scope(r),
        staging: entry.approval.staging,
        production: observation,
        production_authorized_at: r.authorized_at,
        rollback_authorized: !!entry.return_to,
        ...(actual.regression && { regression: actual.regression }),
      });
      if (releaseDecision(receipt, r.revision) === 'release_missing') return pending;
      if (!(await readOptional(evidence, r.run + '.json')))
        await publishOnce(evidence, r.run + '.json', receipt, permitted);
    } else {
      if (unhealthy(observation) || incident(actual)) return pending;
      const name = r.run + '.' + r.stage + '-observed.json';
      if (!(await readOptional(evidence, name)))
        await publishOnce(evidence, name, observation, permitted);
    }
    return { state: 'observed', observation };
  }

  return async (path: string, input: unknown): Promise<WorkerReply> => {
    if (!permitted()) throw failed();
    for (const [id, ticket] of tickets) if (ticket.until <= Date.now()) tickets.delete(id);
    if (path === '/v1/inspect') {
      const r = task.parse(input);
      if (!same(requestFor(r), r) || !same(task.parse(await readPrivate(requests, file(r))), r))
        throw failed();
      const existing = await readOptional(requests, marker(r));
      const state = remote.parse(await transport(target(r), '/v1/state', r));
      if (existing !== undefined) {
        const entry = record.parse(existing);
        if (!same(entry.request, r)) throw failed();
        return observe(entry, state);
      }
      if (tickets.size >= 256) throw failed();
      const entry = await readApproval(r, state);
      const ticket = randomUUID();
      tickets.set(ticket, { entry, until: Date.now() + 5000 });
      return { state: 'prepared', ticket };
    }
    if (path !== '/v1/commit') throw failed();
    const { ticket, request: r } = activation.parse(input);
    const held = tickets.get(ticket);
    tickets.delete(ticket);
    if (!held || !same(held.entry.request, r) || held.until <= Date.now()) throw failed();
    const entry = await readApproval(r, held.entry.baseline);
    if (!same(entry.approval, held.entry.approval) || !same(entry.return_to, held.entry.return_to))
      throw failed();
    // Atomic file creation serializes two prepared activations, including after process death.
    if (
      !(await publishOnce(
        requests,
        marker(r),
        entry,
        () => permitted() && held.until > Date.now() && validGrant(r),
      ))
    )
      throw failed();
    const before = entry.baseline.observation;
    if (!permitted() || !validGrant(r) || held.until <= Date.now()) return pending;
    try {
      await transport(target(r), '/v1/apply', {
        request: r,
        ...(entry.approval.stage === 'production' && { staging: entry.approval.staging }),
        expected: {
          operation: entry.baseline.operation,
          revision: before.revision,
          artifact: before.artifact,
          deployed_at: before.deployed_at,
        },
      });
    } catch {
      // Never trust a write acknowledgement or repeat a timed-out delivery.
    }
    return observe(entry, remote.parse(await transport(target(r), '/v1/state', r)));
  };
}

export async function listenReleaseWorker(paths: Paths) {
  if (
    paths.evidence === paths.requests ||
    !privateDir(paths.evidence, paths.data) ||
    !privateDir(paths.requests, paths.data)
  )
    throw failed();
  return listenAdapter(paths.requests, paths.data, 'worker.sock', releaseWorker(paths));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const evidence = readEnv(process.env, 'RELEASE_EVIDENCE_DIR');
  const requests = readEnv(process.env, 'RELEASE_REQUEST_DIR');
  const data = readEnv(process.env, 'DATA');
  if (!evidence || !requests || !data || readEnv(process.env, 'RELEASE_WORKER') !== '1')
    throw failed();
  const close = await listenReleaseWorker({ evidence, requests, data });
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
}
