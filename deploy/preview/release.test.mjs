import assert from 'node:assert/strict';
import test from 'node:test';
import { localDocker } from './docker.mjs';
import { testRelease } from './release.mjs';

const image = (n) => 'sha256:' + String(n).repeat(64);
function setup() {
  let now = 0;
  const source = {
    project: 'local',
    repository: 'example/local',
    pr: 1,
    head: 'a'.repeat(40),
    configuration: 'v1',
    image: image(1),
    open: true,
    checks: 'success',
  };
  const started = [],
    removed = [],
    events = [];
  const fail = new Set();
  const adapter = {
    async start(image, role) {
      const id = started.length + 1;
      started.push({ image, role, id });
      return { id, image, role };
    },
    async health(id) {
      return !fail.has(id);
    },
    async remove(id) {
      removed.push(id);
    },
    async close() {},
  };
  const advance = (ms) => {
    now += ms;
  };
  const release = testRelease(adapter, {
    current: () => source,
    clock: () => now,
    delay: advance,
    record: (e) => events.push(e),
  });
  const prepare = async () => (await release.prepare({ ...source }, 'operator')).deployment;
  const approve = (d, overrides = {}) =>
    release.approve(d.id, {
      actor: 'reviewer',
      key: d.key,
      target: 'isolated-test',
      canPromote: true,
      allowRollback: true,
      migrationCompatible: true,
      ...overrides,
    });
  const promote = (d) => release.promote(d.id, 'reviewer');
  return {
    source,
    started,
    removed,
    release,
    prepare,
    approve,
    promote,
    fail,
    events,
    advance,
    adapter,
  };
}

test('simultaneous duplicate requests stage once and switch once with twenty probes', async () => {
  const t = setup();
  const [a, b] = await Promise.all([t.prepare(), t.prepare()]);
  assert.equal(a.id, b.id);
  assert.equal((await t.release.preview(a.id)).image, a.image);
  await t.approve(a);
  const [live, duplicate] = await Promise.all([t.promote(a), t.promote(a)]);
  assert.deepEqual(live, duplicate);
  assert.equal(live.deployment.state, 'healthy');
  assert.deepEqual(
    t.started.map((s) => s.role),
    ['preview', 'staging', 'test'],
  );
  assert.ok(t.started.every((s) => s.image === a.image));
  assert.equal(t.events.filter((e) => e.probe).length, 20);
  assert.equal(t.events.at(-1).at, 300000);
  await t.release.retire(a.id);
  assert.deepEqual(t.removed, [1, 2]);
  await assert.rejects(t.release.preview(a.id), /stale/);
});

test('rejects self-approval, modified receipt, unknown target and stale checks', async () => {
  for (const patch of [
    { actor: 'operator' },
    { target: 'production' },
    { key: 'new' },
    { canPromote: false },
    { migrationCompatible: false },
  ]) {
    const t = setup(),
      d = await t.prepare();
    await assert.rejects(t.approve(d, patch), /denied/);
    assert.equal(t.started.length, 2);
  }
  for (const patch of [
    { head: 'b'.repeat(40) },
    { configuration: 'v2' },
    { open: false },
    { checks: 'none' },
    { image: image(2) },
    { pr: 2 },
    {},
  ]) {
    const t = setup(),
      d = await t.prepare();
    await t.approve(d);
    Object.assign(t.source, patch);
    if (!Object.keys(patch).length) t.advance(600000);
    await assert.rejects(t.promote(d), /stale/);
    assert.equal(t.started.length, 2);
  }
});

test('late completion, wrong digest and a failed smoke test cannot yield a verified preview', async () => {
  const t = setup(),
    start = t.adapter.start;
  t.adapter.start = async (...args) => {
    t.source.head = 'b'.repeat(40);
    return start(...args);
  };
  await assert.rejects(t.prepare(), /stale/);
  assert.deepEqual(t.removed, [1]);
  const u = setup();
  u.adapter.start = async () => ({ image: image(9), id: 5 });
  await assert.rejects(u.prepare(), /digest/);
  const v = setup();
  v.fail.add(2);
  await assert.rejects(v.prepare(), /smoke/);
  assert.deepEqual(v.removed, [1, 2]);
});

test('three consecutive errors pause further releases and return only to a healthy permitted target', async () => {
  for (const path of ['compatible', 'unhealthy', 'unauthorized']) {
    const t = setup(),
      d = await t.prepare();
    await t.approve(d);
    await t.promote(d);
    t.source.image = image(2);
    t.source.head = 'b'.repeat(40);
    const next = await t.prepare();
    await t.approve(next, { allowRollback: path !== 'unauthorized' });
    t.fail.add(6);
    if (path === 'unhealthy') t.fail.add(3);
    const result = await t.promote(next);
    assert.equal(result.halted, true);
    assert.equal(result.deployment.state, path === 'compatible' ? 'rolled_back' : 'maintenance');
    assert.equal(result.active, path === 'compatible' ? d.image : null);
    assert.equal(t.events.filter((e) => e.healthy === false).length, 3);
    await assert.rejects(t.promote(next), /stale/);
    await assert.rejects(t.prepare(), /stale/);
  }
});

test('docker adapter pins images, uses no network, rejects other containers and cleans up', async () => {
  const calls = [];
  const docker = localDocker([image(1)], async (args) => {
    calls.push(args);
    return { image: image(1), create: 'a'.repeat(64) }[args[0]] ?? '';
  });
  await assert.rejects(docker.start(image(2), 'test'), /denied/);
  await assert.rejects(docker.start(image(1), 'production'), /denied/);
  await assert.rejects(docker.remove('b'.repeat(64)), /not_owned/);
  assert.equal(calls.length, 0);
  await docker.start(image(1), 'test');
  const args = calls.find((c) => c[0] === 'create');
  assert.equal(args.at(-1), image(1));
  assert.ok(
    ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL'].every((a) =>
      args.includes(a),
    ),
  );
  assert.ok(!args.some((a) => a.includes('docker.sock')));
  await docker.close();
  assert.equal(calls.at(-1)[0], 'rm');
  assert.throws(() => localDocker(['other.example/image:latest']), /image_not_allowed/);
});
