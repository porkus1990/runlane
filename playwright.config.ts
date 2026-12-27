import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env['E2E_PORT'] ?? 4318);
// `scripts/e2e-parallel.sh` runs independent parts side by side, each with its own server and data.
const data = process.env['E2E_DATA'] ?? 'data/e2e';
const build = process.env['E2E_SKIP_BUILD'] === '1' ? '' : 'pnpm build && ';

export default defineConfig({
  testDir: './e2e',
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  outputDir: process.env['E2E_OUTPUT'] ?? 'test-results',
  // One server with one database for all specs.
  workers: 1,
  use: {
    baseURL: `http://localhost:${port}`,
    // Specs call the API with `page.request` (no browser, so no Origin); the server demands one
    // for cookie-authenticated writes.
    extraHTTPHeaders: { origin: `http://localhost:${port}` },
    locale: 'de-DE',
    trace: 'retain-on-failure',
  },
  projects: [
    // Creates the owner once; every other spec builds on it.
    { name: 'setup', testMatch: /.*\.setup\.ts/ },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, dependencies: ['setup'] },
  ],
  webServer: {
    // A fresh data directory, so that every run starts with the first-time setup.
    command:
      `rm -rf ${data} ${data}-projects && mkdir -p ${data}-projects && ` +
      `${build}node apps/server/src/main.ts serve`,
    // No `url`: probing a free port on 127.0.0.1 hangs for over two minutes under WSL2
    // (mirrored networking). Wait for the server's own line instead.
    stdout: 'pipe',
    wait: { stdout: /Runlane läuft/ },
    reuseExistingServer: false,
    env: {
      RUNLANE_PORT: String(port),
      RUNLANE_DATA: data,
      RUNLANE_SETUP_TOKEN: 'e2e-setup-token-not-secret',
      RUNLANE_LOG_LEVEL: 'warn',
      // Empty values keep a local .env from creating the owner before the setup test.
      RUNLANE_OWNER_EMAIL: '',
      RUNLANE_HOST: '127.0.0.1',
      RUNLANE_PUBLIC_URL: '',
      // Scripted executor: run specs, and approvals that steer runs through the card text.
      RUNLANE_EMBEDDED_RUNNER: '1',
      RUNLANE_FAKE_EXECUTOR: '1',
      // Registers the fake sync connector with invented boards (apps/server/src/modules/sync-e2e-fake.ts).
      RUNLANE_E2E_FAKE_SYNC: '1',
      // The specs start runs themselves: no watcher running them by itself.
      RUNLANE_SYNC_PROBE_SECONDS: '0',
      // The import spec scans this folder and lets the fake agent analyse it.
      RUNLANE_PROJECTS_ROOT: `${data}-projects`,
    },
  },
});
