import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../..', import.meta.url));
const changes = [
  [9, 'Beispiellauf starten', 'Die Karte wird lokal bearbeitet.'],
  [18, 'Rückfrage anzeigen', 'Welche Einheit soll die Achse verwenden?'],
  [27, 'Meter (m)', 'Antwort: m'],
  [36, 'Prüfung anzeigen', 'Simulierter Pull Request #42'],
  [48, 'Simulierten Merge abschließen', /^Erledigt —/],
];

async function check(bundle) {
  const site = join(bundle, 'site/alpha');
  await Promise.all(
    ['style.css', 'poster.svg', 'player.js', 'demo.webm'].map((file) => access(join(site, file))),
  );
  for (const [language, page] of [
    ['de', 'index.html'],
    ['en', 'en.html'],
  ]) {
    const html = await readFile(join(site, page), 'utf8');
    const subtitles = await readFile(join(site, `demo.${language}.vtt`), 'utf8');
    await access(join(site, `transcript.${language}.html`));
    const expectedStarts = [0, ...changes.map(([second]) => second)];
    const times = Array.from(
      subtitles.matchAll(/^(\d\d):(\d\d):(\d\d)\.\d{3} --> /gm),
      ([, hours, minutes, seconds]) =>
        Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds),
    );
    if (!subtitles.startsWith('WEBVTT\n') || times.join() !== expectedStarts.join()) {
      throw new Error(`unexpected subtitle timing for ${language}`);
    }
    for (const reference of [
      'poster.svg',
      'demo.webm',
      'demo.de.vtt',
      'demo.en.vtt',
      `transcript.${language}.html`,
      'player.js',
    ]) {
      if (!html.includes(`"${reference}"`)) throw new Error(`${page} is missing ${reference}`);
    }
  }
  console.log('media: both pages, poster, subtitle timings and transcripts checked');
}

async function record(output, webDist) {
  const [{ chromium, expect }, { buildApp }, { loadConfig }, { openDatabase }] = await Promise.all([
    import('@playwright/test'),
    import('../../apps/server/src/app.ts'),
    import('../../apps/server/src/config.ts'),
    import('../../packages/db/src/index.ts'),
  ]);
  await access(join(webDist, 'index.html'));
  await mkdir(output, { recursive: true });
  const scratch = await mkdtemp(join(tmpdir(), 'werkbank-demo-film-'));
  const password = randomUUID();
  const email = 'demo@example.org';
  const config = loadConfig({
    WERKBANK_PORT: '0',
    WERKBANK_DATA: scratch,
    WERKBANK_WEB_DIST: webDist,
    WERKBANK_BACKUP: '0',
    WERKBANK_OWNER_EMAIL: email,
    WERKBANK_OWNER_PASSWORD: password,
    WERKBANK_LOG_LEVEL: 'silent',
  });
  const db = openDatabase(join(scratch, 'werkbank.db'));
  let app;
  let browser;
  try {
    app = await buildApp({
      config,
      db,
      fetcher: async () => {
        throw new Error('External requests are disabled for media capture');
      },
    });
    const baseURL = await app.listen({ port: config.port, host: config.host });
    browser = await chromium.launch();
    const viewport = { width: 1280, height: 720 };
    const login = await browser.newContext({ baseURL });
    const response = await login.request.post('/api/auth/login', { data: { email, password } });
    if (!response.ok()) throw new Error(`Test login failed (${response.status()})`);
    const storageState = await login.storageState();
    await login.close();
    const capture = await browser.newContext({
      baseURL,
      storageState,
      locale: 'de-DE',
      colorScheme: 'light',
      viewport,
      recordVideo: { dir: scratch, size: viewport },
    });
    await capture.route('**/*', (route) =>
      new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort(),
    );
    await capture.addInitScript(() => localStorage.setItem('werkbank.language', 'de'));
    const page = await capture.newPage();
    const video = page.video();
    const started = performance.now();
    await page.goto('/demo');
    await expect(page.getByText('Radatlas · RAD-7')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Höhenprofil verbessern' })).toBeVisible();
    for (const [second, action, result] of changes) {
      await delay(started + second * 1000 - performance.now());
      await page.getByRole('button', { name: action, exact: true }).click();
      await expect(page.getByText(result, { exact: true })).toBeVisible();
      await expect(page.getByText('Simulation · keine echten Daten')).toBeVisible();
      if (second === 36) {
        await expect(page.locator('pre')).toHaveText('Achse auf m umgestellt');
        await expect(
          page.getByText('Die Prüfung war erfolgreich. Der Merge ist simuliert.'),
        ).toBeVisible();
      }
    }
    await delay(started + 60_000 - performance.now());
    await capture.close();
    await video.saveAs(join(output, 'demo.webm'));
    console.log('media: recorded the synthetic Radatlas workflow to demo.webm');
  } finally {
    await browser?.close();
    await app?.close();
    db.$client.close();
    await rm(scratch, { recursive: true, force: true });
  }
}

const [, , command, target, assets] = process.argv;
if (command === '--check') await check(resolve(target ?? repo));
else if (command === '--record') {
  await record(
    resolve(target ?? join(repo, 'site/alpha')),
    resolve(assets ?? join(repo, 'apps/web/dist')),
  );
} else
  throw new Error(
    'Usage: node scripts/alpha/media.mjs --check [bundle] | --record [output] [web-dist]',
  );
