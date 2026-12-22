/** Real loopback HTTP and built runner file, with an isolated home and simulated service manager. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestApp, loginOwner } from '../apps/server/src/testing/app.ts';
import { hashToken } from '../apps/server/src/auth/tokens.ts';
import { runInstall, runUnpair } from '../apps/runner/src/install.ts';
import { readCredential } from '../apps/runner/src/credentials.ts';
const home = mkdtempSync(join(tmpdir(), 'runlane-pairing-'));
const app = await createTestApp({ WERKBANK_DATA: join(home, 'test-server'), WERKBANK_BACKUP: '0' });
try {
  const server = await app.listen({ host: '127.0.0.1', port: 0 });
  const cookies = await loginOwner(app);
  const { projects, apiTokens } = app.ctx.repos;
  const project = projects.create({ name: 'Demo', slug: 'demo', sort: 'a' });
  const bundle = (await app.inject({ url: '/api/runners/package', cookies })).json();
  assert.ok(bundle.available && bundle.setup_url && bundle.url);
  const download = await app.inject({ url: bundle.url, cookies });
  assert.equal(download.statusCode, 200);
  const program = join(home, 'download.mjs');
  writeFileSync(program, download.rawPayload);
  const codes = [],
    events = [];
  const deps = {
    home,
    program,
    node: process.execPath,
    platform: 'linux',
    env: {},
    pollInterval: 125,
    checkAccount: () => ({ home, projects: join(home, 'projects') }),
    askToken: async () => assert.fail('Unnecessary manual credential request'),
    systemctl: (args) => events.push(args.join(' ')),
    log: (line) => {
      assert.ok(!/wb[dp]_/.test(line));
      if (line.startsWith('Code: ')) codes.push(line.slice(6));
    },
  };
  const args = ['--server', server, '--no-start'];
  const file = join(home, '.config/werkbank-runner/credential');
  const read = () => readCredential(file).token;
  async function approve(renew) {
    const flags = renew ? [...args, '--re-pair'] : args;
    const pending = runInstall(flags, deps);
    const started = Date.now();
    while (!codes.length && Date.now() - started < 5000)
      await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 10))]);
    assert.ok(codes.length);
    const code = codes.shift();
    const approve = await app.inject({
      method: 'POST',
      url: '/api/runners/pairing/approve',
      cookies,
      payload: { code, project_id: project.id },
    });
    assert.equal(approve.statusCode, 204);
    await pending;
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(apiTokens.findByHash(hashToken(read())).project_id, project.id);
    assert.equal(existsSync(join(home, '.config/werkbank-runner/pairing-pending')), false);
    const unit = readFileSync(join(home, '.config/systemd/user/werkbank-runner.service'), 'utf8');
    assert.ok(!unit.includes(read()) && !unit.includes(code));
  }
  await approve(false);
  const first = hashToken(read());
  await runInstall(args, deps);
  assert.equal(first, hashToken(read()));
  assert.equal(codes.length, 0);
  await approve(true);
  assert.ok(!apiTokens.findByHash(first));
  const second = hashToken(read());
  assert.notEqual(first, second);
  await runUnpair(deps);
  assert.ok(!apiTokens.findByHash(second));
  assert.ok(!existsSync(file));
  assert.equal(events.length, 1);
  console.log(
    JSON.stringify({
      version: bundle.version,
      transport: 'loopback',
      projectScoped: true,
      renewed: true,
      revoked: true,
      service: 'simulated',
    }),
  );
} finally {
  await app.close();
  rmSync(home, { recursive: true, force: true });
}
