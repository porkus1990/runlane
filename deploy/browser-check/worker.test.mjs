import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const project = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const revision = '76c5479d7796f2c2b1ff64adfb6862e56d3e4c27';
const script = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const marker = 'fixture-password-for-e03';
const session = 'fixture-session-for-e03';
const longText =
  'Ein langer Beispielsatz prüft, ob der Inhalt auch in der schmalen Vorschau über mehrere sichtbare Zeilen hinweg lesbar bleibt.';

function fixtureHtml(mode, foreign) {
  const view =
    `<h1>Testkonto</h1><p>${longText}</p><img src="/image.svg" alt="Testbild">` +
    (mode === 'missing' ? '' : '<button id="action">Fehler anzeigen</button>') +
    '<p role="alert"></p>';
  const requests = {
    host: `fetch(${JSON.stringify(foreign + '/blocked')}).catch(() => {});`,
    path: "fetch('/blocked').catch(() => {});",
  };
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <style>body{width:auto} p{overflow-wrap:anywhere} button:focus-visible{outline:2px solid blue}</style>
    <main>
      <form><label>Konto <input name="username"></label>
      <label>Passwort <input name="password" type="password"></label><button>Anmelden</button></form>
    </main>
    <script>
      ${requests[mode] ?? ''}
      document.querySelector('form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const response = await fetch('/login', { method: 'POST', body: new URLSearchParams(new FormData(event.currentTarget)) });
        if (!response.ok) return;
        const proof = await fetch('/session');
        if (!proof.ok || ${mode === 'cancel'} || ${mode === 'timeout'}) return;
        document.querySelector('main').innerHTML = ${JSON.stringify(view)};
        await Promise.all([...document.images].map(img => img.decode().catch(() => {})));
        document.querySelector('h1').hidden = false;
        document.querySelector('#action')?.addEventListener('click', () => {
          document.querySelector('[role=alert]').textContent = 'Beispiel fehlgeschlagen';
        });
      });
    </script>`.replace('<h1>Testkonto</h1>', '<h1 hidden>Testkonto</h1>');
}

async function serve(t, handle) {
  const server = createServer(handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function setup(t, mode, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'runlane-e03-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const requests = [];
  let loginObserved;
  const loggedIn = new Promise((resolve) => {
    loginObserved = resolve;
  });
  const foreign = await serve(t, (req, res) => {
    requests.push(['foreign', req.url]);
    res.writeHead(204).end();
  });
  const origin = await serve(t, async (req, res) => {
    requests.push([req.method, req.url, req.headers.cookie]);
    if (req.url === '/') {
      if (mode === 'redirect') res.writeHead(302, { location: foreign + '/blocked' }).end();
      else res.writeHead(200, { 'content-type': 'text/html' }).end(fixtureHtml(mode, foreign));
    } else if (req.url === '/login' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body === 'username=test-account&password=' + marker) {
        res
          .writeHead(200, {
            'set-cookie': 'sid=' + session + '; HttpOnly; SameSite=Strict; Path=/',
          })
          .end();
      } else res.writeHead(401).end();
    } else if (req.url === '/session') {
      const authenticated = req.headers.cookie === 'sid=' + session;
      res.writeHead(authenticated ? 200 : 401).end();
      if (authenticated) loginObserved();
    } else if (req.url === '/image.svg' && mode !== 'broken') {
      res
        .writeHead(200, { 'content-type': 'image/svg+xml' })
        .end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#222"/></svg>',
        );
    } else res.writeHead(404).end();
  });

  const profile = {
    enabled: true,
    commit: revision,
    origin,
    path: '/',
    browser: 'chromium',
    device: 'mobile',
    timeoutMs: 45000,
    locale: 'de-DE',
    dataVersion: 'fixture-v1',
    testFile: 'preview.test.json',
    credentialsFile: 'preview.credentials.json',
    requests: [
      { method: 'GET', path: '/image.svg' },
      { method: 'POST', path: '/login' },
      { method: 'GET', path: '/session' },
    ],
    ...options,
  };
  const write = (filename, object) =>
    writeFile(join(root, filename), JSON.stringify(object), { mode: 0o600 });
  await write(`${project}.local.json`, profile);
  await write('preview.test.json', {
    usernameLabel: 'Konto',
    passwordLabel: 'Passwort',
    loginButton: 'Anmelden',
    authenticatedHeading: 'Testkonto',
    actionButton: 'Fehler anzeigen',
    longText,
    expectedAlert: 'Beispiel fehlgeschlagen',
  });
  await write('preview.credentials.json', { username: 'test-account', password: marker });
  const output = join(root, 'results');

  function run(attempt, extra = []) {
    let child;
    const completion = new Promise((resolve) => {
      child = execFile(
        process.execPath,
        [script, root, output, project, 'local', revision, attempt, ...extra],
        { timeout: 60000, env: { ...process.env, TMPDIR: root } },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }),
      );
    });
    t.after(() => child.kill());
    return { child, completion };
  }

  async function result(attempt) {
    const directory = join(output, revision, attempt);
    const raw = await readFile(join(directory, 'result.json'), 'utf8');
    assert.doesNotMatch(raw, new RegExp(`${marker}|${session}`));
    const data = JSON.parse(raw);
    assert.deepEqual(
      (await readdir(directory)).sort(),
      data.screenshot ? ['preview.png', 'result.json'] : ['result.json'],
    );
    if (data.screenshot) {
      const png = await readFile(join(directory, 'preview.png'));
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(data.screenshotSha256, createHash('sha256').update(png).digest('hex'));
    }
    return data;
  }

  return { run, result, requests, loggedIn };
}

function assertRedacted(output) {
  assert.doesNotMatch(output.stdout + output.stderr, new RegExp(`${marker}|${session}`));
}

test('operator profile blocks off-box origins, disabled profiles and caller-supplied arguments', async (t) => {
  for (const [options, extra, expected] of [
    [{ origin: 'https://example.invalid' }, [], 'preview_isolation_required'],
    [{ enabled: false }, [], 'profile_disabled'],
    [{ commit: 'a'.repeat(40) }, [], 'revision_mismatch'],
    [{}, ['http://127.0.0.1:1234'], 'invalid_job'],
  ]) {
    const fixture = await setup(t, 'normal', options);
    const output = await fixture.run('blocked', extra).completion;
    assert.equal(output.error?.code, 1);
    assert.equal(JSON.parse(output.stderr).error, expected);
    assert.deepEqual(fixture.requests, []);
    assertRedacted(output);
  }
});

test('pinned local project logs in with keyboard and writes revision-bound proof', async (t) => {
  const fixture = await setup(t, 'normal');
  const output = await fixture.run('normal').completion;
  assert.equal(
    output.error?.code,
    undefined,
    (output.stdout || output.stderr) +
      JSON.stringify(fixture.requests.map(([method, path]) => [method, path])),
  );
  assertRedacted(output);
  const proof = await fixture.result('normal');
  assert.equal(proof.status, 'passed');
  assert.equal(proof.revision, revision);
  assert.equal(proof.profile, 'local');
  assert.equal(proof.screenshotPhase, 'before_login');
  assert.deepEqual(proof.viewport, { width: 390, height: 844 });
  assert(
    fixture.requests.some(
      ([method, path, cookie]) =>
        method === 'GET' && path === '/session' && cookie === 'sid=' + session,
    ),
  );
  const duplicate = await fixture.run('normal').completion;
  assert.equal(JSON.parse(duplicate.stderr).error, 'attempt_exists');
  assert.deepEqual(await fixture.result('normal'), proof);
});

test('blocked host, unlisted route and redirects never reach their destinations', async (t) => {
  for (const [mode, expected] of [
    ['host', 'blocked_request'],
    ['path', 'blocked_request'],
    ['redirect', 'redirect_blocked'],
  ]) {
    const fixture = await setup(t, mode);
    const output = await fixture.run(mode).completion;
    assert.equal(output.error?.code, 1);
    assertRedacted(output);
    assert.equal((await fixture.result(mode)).error, expected);
    assert(fixture.requests.every(([method, path]) => method !== 'foreign' && path !== '/blocked'));
  }
});

test('broken images, missing buttons and time limits have distinct results', async (t) => {
  for (const [mode, expected] of [
    ['broken', 'broken_image'],
    ['missing', 'button_missing'],
    ['timeout', 'timed_out'],
  ]) {
    const fixture = await setup(t, mode, mode === 'timeout' ? { timeoutMs: 15000 } : {});
    const output = await fixture.run(mode).completion;
    assert.equal(output.error?.code, 1);
    assertRedacted(output);
    assert.equal((await fixture.result(mode)).error, expected);
  }
});

test('cancellation closes the browser and the next job receives no prior cookies', async (t) => {
  const fixture = await setup(t, 'cancel');
  const run = fixture.run('cancel');
  await Promise.race([
    fixture.loggedIn,
    run.completion.then((output) =>
      assert.fail(output.stdout || output.stderr || 'worker closed before login'),
    ),
  ]);
  assert(run.child.kill('SIGTERM'));
  const output = await run.completion;
  assert.equal(output.error?.code, 1);
  assertRedacted(output);
  assert.equal((await fixture.result('cancel')).error, 'cancelled');

  const next = fixture.run('after-cancel');
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          clearInterval(poll);
          reject(new Error('next job did not open preview'));
        }, 45000);
        const poll = setInterval(() => {
          if (fixture.requests.filter(([, path]) => path === '/').length === 2) {
            clearInterval(poll);
            clearTimeout(deadline);
            resolve();
          }
        }, 20);
      }),
      next.completion.then((output) =>
        assert.fail(output.stdout || output.stderr || 'next job closed'),
      ),
    ]);
    assert.deepEqual(
      fixture.requests.filter(([, path]) => path === '/').map(([, , cookie]) => cookie),
      [undefined, undefined],
    );
  } finally {
    next.child.kill('SIGTERM');
    await next.completion;
  }
});
