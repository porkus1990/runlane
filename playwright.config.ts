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
      WERKBANK_PORT: String(port),
      WERKBANK_DATA: data,
      WERKBANK_SETUP_TOKEN: 'e2e-setup-token-not-secret',
      WERKBANK_LOG_LEVEL: 'warn',
      // Empty values keep a local .env from creating the owner before the setup test.
      WERKBANK_OWNER_EMAIL: '',
      WERKBANK_HOST: '127.0.0.1',
      WERKBANK_PUBLIC_URL: '',
      // Scripted executor: run specs, and approvals that steer runs through the card text.
      WERKBANK_EMBEDDED_RUNNER: '1',
      WERKBANK_FAKE_EXECUTOR: '1',
      // The import spec scans this folder and lets the fake agent analyse it.
      WERKBANK_PROJECTS_ROOT: `${data}-projects`,
    },
  },
});
