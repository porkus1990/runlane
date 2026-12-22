#!/usr/bin/env node
/* global document, matchMedia, getComputedStyle */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CheckError, devices, loadCredentials, loadProfile, parseJob } from './profile.mjs';

async function denyProxy() {
  const server = createServer((_req, res) => res.writeHead(403).end());
  server.on('connect', (_req, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

function check(condition, code) {
  if (!condition) throw new CheckError(code);
}

async function inspectPage(page, test, credentials) {
  const control = (name) => page.getByRole('button', { name, exact: true });
  const signIn = control(test.loginButton);
  check(await signIn.isVisible(), 'login_button_missing');
  await page.getByLabel(test.usernameLabel, { exact: true }).fill(credentials.username);
  await page.getByLabel(test.passwordLabel, { exact: true }).fill(credentials.password);
  await page.getByRole('textbox', { name: test.usernameLabel, exact: true }).focus();
  await page.keyboard.press('Tab');
  check(
    await page
      .getByLabel(test.passwordLabel, { exact: true })
      .evaluate((el) => el === document.activeElement),
    'login_focus_order',
  );
  await page.keyboard.press('Tab');
  check(await signIn.evaluate((el) => el === document.activeElement), 'login_focus_order');
  await page.keyboard.press('Enter');
  await page
    .getByRole('heading', { name: test.authenticatedHeading, exact: true })
    .waitFor({ state: 'visible' });

  check(
    await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches),
    'reduced_motion_missing',
  );
  const longText = page.getByText(test.longText, { exact: true });
  check(
    (await longText.isVisible()) &&
      (await longText.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.scrollHeight <= el.clientHeight &&
          document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      )),
    'long_text_overflow',
  );
  check(
    await page
      .locator('img')
      .evaluateAll(
        (images) =>
          images.length > 0 &&
          images.every(
            (image) => image.complete && image.naturalWidth > 0 && image.hasAttribute('alt'),
          ),
      ),
    'broken_image',
  );

  const action = control(test.actionButton);
  check(await action.isVisible(), 'button_missing');
  // Reach the configured action by keyboard from the focus left by the login.
  for (
    let tab = 0;
    tab < 30 && !(await action.evaluate((el) => el === document.activeElement));
    tab++
  ) {
    await page.keyboard.press('Tab');
  }
  check(
    await action.evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        el === document.activeElement &&
        el.matches(':focus-visible') &&
        ((style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) ||
          style.boxShadow !== 'none')
      );
    }),
    'button_focus_missing',
  );
  await page.keyboard.press('Enter');
  await page
    .getByRole('alert')
    .and(page.getByText(test.expectedAlert, { exact: true }))
    .waitFor({ state: 'visible' });
}

async function browserCheck(config, registry, output, stop) {
  const { profile, test } = config;
  const started = performance.now();
  const signal = AbortSignal.any([stop, AbortSignal.timeout(profile.timeoutMs)]);
  const allowed = new Set([
    `GET ${profile.path}`,
    ...profile.requests.map(({ method, path }) => `${method} ${path}`),
  ]);
  let context;
  let browser;
  let proxy;
  let failure;
  let screenshot;
  let screenshotSha256;
  let version;
  let stage = 'browser_start';
  const abort = () => {
    void browser?.close().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    proxy = await denyProxy();
    const { chromium } = await import('@playwright/test');
    signal.throwIfAborted();
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      chromiumSandbox: true,
      timeout: Math.max(1, Math.floor(profile.timeoutMs - (performance.now() - started))),
      env: { PATH: '/usr/bin:/bin' },
      args: [
        `--proxy-server=http://127.0.0.1:${proxy.address().port}`,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-quic',
      ],
    });
    version = browser.version();
    signal.throwIfAborted();
    context = await browser.newContext({
      ...devices[profile.device],
      locale: profile.locale,
      timezoneId: 'Europe/Berlin',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
      acceptDownloads: false,
    });
    context.setDefaultTimeout(profile.timeoutMs);
    await context.routeWebSocket('**/*', (socket) => {
      failure ??= 'blocked_request';
      void socket.close();
    });
    const page = await context.newPage();
    page.on('pageerror', () => {
      failure ??= 'page_error';
    });
    await context.route('**/*', async (route) => {
      try {
        signal.throwIfAborted();
        const request = route.request();
        const target = new URL(request.url());
        if (
          target.origin !== profile.origin ||
          target.username ||
          target.password ||
          target.search ||
          !allowed.has(`${request.method()} ${target.pathname}`) ||
          request.frame() !== page.mainFrame()
        ) {
          failure ??= 'blocked_request';
          await route.abort();
          return;
        }
        // The worker is the only egress path. Never let either client follow a redirect.
        const response = await route.fetch({ maxRedirects: 0, timeout: profile.timeoutMs });
        if (response.status() >= 300 && response.status() < 400) {
          failure ??= 'redirect_blocked';
          await route.abort();
          return;
        }
        await route.fulfill({ response });
      } catch {
        failure ??= 'request_failed';
        await route.abort().catch(() => {});
      }
    });
    stage = 'navigation';
    const entry = await page.goto(profile.origin + profile.path);
    check(entry?.ok(), 'preview_unavailable');
    check(!failure, failure);
    stage = 'screenshot';
    const capture = await page.screenshot({ animations: 'disabled', caret: 'hide' });
    // The screenshot predates credential entry and the context remains private and ephemeral.
    await writeFile(join(output, 'preview.png'), capture, { flag: 'wx', mode: 0o600 });
    screenshot = 'preview.png';
    screenshotSha256 = createHash('sha256').update(capture).digest('hex');
    check(!failure, failure);
    stage = 'interaction';
    await inspectPage(page, test, await loadCredentials(registry, profile.credentialsFile));
  } catch (error) {
    failure ??=
      error instanceof CheckError
        ? error.code
        : error?.name === 'TimeoutError'
          ? 'timed_out'
          : browser
            ? 'check_failed'
            : 'browser_unavailable';
  } finally {
    signal.removeEventListener('abort', abort);
    await context?.close().catch(() => {
      failure ??= 'cleanup_failed';
    });
    await browser?.close().catch(() => {
      failure ??= 'cleanup_failed';
    });
    if (proxy) await new Promise((resolve) => proxy.close(resolve));
  }
  if (signal.aborted) failure = stop.aborted ? 'cancelled' : 'timed_out';
  return { failure, screenshot, screenshotSha256, version, stage };
}

async function run() {
  const args = process.argv.slice(2);
  check(args.length === 6 && isAbsolute(args[1]), 'invalid_job');
  const [registry, results, ...ids] = args;
  const job = parseJob(...ids);
  const config = await loadProfile(registry, job);
  const parent = join(results, job.revision);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const output = join(parent, job.attempt);
  await mkdir(output, { mode: 0o700 }).catch((error) => {
    throw new CheckError(error.code === 'EEXIST' ? 'attempt_exists' : 'output_unavailable');
  });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    const { failure, screenshot, screenshotSha256, version, stage } = await browserCheck(
      config,
      registry,
      output,
      controller.signal,
    );
    const { profile } = config;
    const result = {
      ...job,
      testedAt: new Date().toISOString(),
      source: 'local_preview',
      role: 'synthetic_test_account',
      locale: profile.locale,
      timezone: 'Europe/Berlin',
      device: profile.device,
      ...devices[profile.device],
      browser: profile.browser,
      browserVersion: version,
      dataVersion: profile.dataVersion,
      screenshot,
      screenshotSha256,
      screenshotPhase: screenshot ? 'before_login' : undefined,
      status: failure ? 'failed' : 'passed',
      error: failure,
      failedStage: failure ? stage : undefined,
    };
    await writeFile(join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        status: result.status,
        error: result.error,
        failedStage: result.failedStage,
      }),
    );
    if (failure) process.exitCode = 1;
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}

for (const name of Object.keys(process.env)) {
  if (
    /^(?:DEBUG|DEBUG_FILE|PWDEBUG.*|PLAYWRIGHT_DEBUG|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)$/i.test(name)
  ) {
    delete process.env[name];
  }
}
try {
  await run();
} catch (error) {
  console.error(
    JSON.stringify({
      status: 'failed',
      error: error instanceof CheckError ? error.code : 'worker_failed',
    }),
  );
  process.exitCode = 1;
}
