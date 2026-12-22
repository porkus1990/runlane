import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

function requireState(valid, reason = 'release.stale') {
  if (!valid) throw new Error(reason);
}

function key(source) {
  const { project, repository, pr, head, configuration, image } = source;
  requireState(
    [project, repository, configuration].every(
      (x) => typeof x === 'string' && /^[a-zA-Z0-9._/-]{1,140}$/.test(x),
    ) &&
      Number.isSafeInteger(pr) &&
      pr > 0 &&
      /^[a-f0-9]{40}$/.test(head) &&
      /^sha256:[a-f0-9]{64}$/.test(image),
    'release.source',
  );
  return createHash('sha256')
    .update(JSON.stringify([project, repository, pr, head, configuration, image]))
    .digest('hex');
}

/** One short-lived, operator-owned isolated test target. No production transport. */
export function testRelease(
  adapter,
  { current, clock = Date.now, delay = sleep, record = () => {} },
) {
  let active,
    candidate,
    halted = false;
  let queue = Promise.resolve();
  function serial(body) {
    const next = queue.then(body);
    queue = next.catch(() => {});
    return next;
  }
  function status() {
    const value = candidate && {
      id: candidate.id,
      key: candidate.key,
      state: candidate.state,
      image: candidate.image,
      expires: candidate.expires,
      previous: candidate.previous?.image ?? null,
      approvedBy: candidate.approvedBy ?? null,
      approvalExpires: candidate.approvalExpires ?? null,
      target: 'isolated-test',
      priceMicros: 0,
      rollback: candidate.rollback,
    };
    return { deployment: value, active: active?.image ?? null, halted };
  }
  function transition(state) {
    candidate.state = state;
    record({ at: clock(), ...status() });
  }
  async function check(id) {
    requireState(!halted && candidate && candidate.id === id && clock() < candidate.expires);
    const latest = await current();
    requireState(
      key(latest) === candidate.key && latest.open === true && latest.checks === 'success',
    );
  }
  async function discard() {
    if (!candidate) return;
    for (const slot of ['preview', 'staging']) {
      if (candidate[slot]) {
        await adapter.remove(candidate[slot].id);
        candidate[slot] = undefined;
      }
    }
    candidate = undefined;
  }
  async function prepare(source, actor) {
    const pinned = key(source);
    requireState(!halted && actor && pinned === key(await current()));
    if (candidate && candidate.key === pinned && candidate.expires > clock()) {
      await check(candidate.id);
      return status();
    }
    await discard();
    candidate = {
      key: pinned,
      id: randomUUID(),
      image: source.image,
      requestedBy: actor,
      previous: active,
      expires: clock() + 86400000,
    };
    transition('prepared');
    try {
      await check(candidate.id);
      candidate.preview = await adapter.start(candidate.image, 'preview');
      await check(candidate.id);
      requireState(candidate.preview.image === source.image, 'release.digest');
      transition('staging');
      candidate.staging = await adapter.start(candidate.image, 'staging');
      await check(candidate.id);
      requireState(
        candidate.staging.image === source.image && (await adapter.health(candidate.staging.id)),
        'release.smoke',
      );
      await check(candidate.id);
      transition('verified');
      return status();
    } catch (error) {
      transition('failed');
      await discard();
      throw error;
    }
  }
  async function approve(id, approval) {
    await check(id);
    requireState(
      candidate.state === 'verified' &&
        approval.key === candidate.key &&
        approval.target === 'isolated-test' &&
        approval.actor &&
        approval.actor !== candidate.requestedBy &&
        approval.canPromote === true &&
        approval.migrationCompatible === true,
      'release.denied',
    );
    candidate.approvedBy = approval.actor;
    candidate.approvalExpires = clock() + 600000;
    candidate.rollback = approval.allowRollback === true;
    transition('approved');
    return status();
  }
  async function promote(id, actor) {
    await check(id);
    requireState(candidate.approvedBy === actor, 'release.denied');
    if (candidate.state === 'healthy') return status();
    requireState(candidate.state === 'approved' && clock() < candidate.approvalExpires);
    requireState(await adapter.health(candidate.staging.id), 'release.smoke');
    transition('deploying');
    let next;
    try {
      next = await adapter.start(candidate.image, 'test');
      await check(id);
      requireState(clock() < candidate.approvalExpires && next.image === candidate.image);
      active = next;
      transition('monitoring');
      let failures = 0;
      for (let i = 0; i < 20; i++) {
        await delay(15000);
        const healthy = await adapter.health(next.id);
        failures = healthy ? 0 : failures + 1;
        record({ at: clock(), id, probe: i + 1, healthy });
        if (failures >= 3) {
          halted = true;
          if (
            candidate.rollback &&
            candidate.previous &&
            (await adapter.health(candidate.previous.id))
          ) {
            active = candidate.previous;
            transition('rolled_back');
            await adapter.remove(next.id);
          } else {
            active = undefined;
            transition('maintenance');
          }
          return status();
        }
      }
      requireState(!failures, 'release.inconclusive');
      transition('healthy');
      return status();
    } catch (error) {
      if (candidate.state !== 'rolled_back') {
        halted = true;
        if (active === next) active = undefined;
        transition('maintenance');
      }
      throw error;
    }
  }
  return {
    prepare: (...args) => serial(() => prepare(...args)),
    approve: (...args) => serial(() => approve(...args)),
    promote: (...args) => serial(() => promote(...args)),
    async preview(id) {
      return serial(async () => {
        await check(id);
        requireState(
          candidate.preview && (await adapter.health(candidate.preview.id)),
          'release.unhealthy',
        );
        return { image: candidate.preview.image, expires: candidate.expires };
      });
    },
    retire: (id) =>
      serial(async () => {
        requireState(candidate?.id === id);
        await discard();
      }),
    close: () => serial(() => adapter.close()),
    status,
  };
}
