import { fork, type ChildProcess } from 'node:child_process';
import { expect, test } from '@playwright/test';

function next<T>(server: ChildProcess) {
  return new Promise<T>((resolve, reject) => {
    const stopped = () => reject(new Error('Local Sentry fixture stopped'));
    server.once('exit', stopped);
    server.once('message', (message: T) => {
      server.off('exit', stopped);
      resolve(message);
    });
  });
}

test.use({ viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });

test('the owner authorises one Sentry release, a verified regression creates exactly one order without a click', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const server = fork(new URL('../apps/server/src/testing/sentry-browser.ts', import.meta.url));
  const ready = next<{ url: string; cookies: Record<string, string> }>(server);
  const context = page.context();
  try {
    const { url, cookies } = await ready;
    await context.addCookies(
      Object.entries(cookies).map(([name, value]) => ({ name, value, url })),
    );
    await page.setExtraHTTPHeaders({ origin: url });
    const requests: string[] = [];
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/api/')) requests.push(request.method() + ' ' + path);
    });
    const open = () => page.getByRole('button', { name: 'Auftragsautomatik', exact: true }).click();
    await page.goto(url + '/projects/food');
    await expect(page.locator('body')).toContainText('Food');
    await open();
    await page.getByLabel('Numerische Gruppen-ID').fill('33');
    await page.getByLabel('Ausgelieferte Version').fill('build-40');
    await page
      .getByLabel('Zeitpunkt der Auslieferung')
      .fill(new Date(Date.now() - 120_000).toISOString().slice(0, 16));
    await page.getByLabel(/Erforderlicher CI-Check/).fill('smoke');
    await page.getByRole('button', { name: 'Regressionen prüfen und Auftrag erlauben' }).click();
    await expect(page.getByText(/Überwachung aktiv/)).toBeVisible();
    const result = next<{ orders: string[] }>(server);
    server.send('regression');
    expect((await result).orders).toEqual(['source']);
    await page.reload();
    await open();
    await expect(page.getByText(/Auftrag erteilt/)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Private Sentry content');
    expect(
      requests.filter(
        (r) => r.endsWith('/move') || (r.startsWith('POST ') && r.endsWith('/automation')),
      ),
    ).toEqual([]);
    expect(
      requests.filter((r) => r.startsWith('POST ') && r.endsWith('/automation/sentry')),
    ).toHaveLength(1);
    const report = {
      apiRequests: requests.length,
      grants: 1,
      orders: 1,
      manualStarts: 0,
      moves: 0,
      externalCostUsd: 0,
    };
    await info.attach('pilot.json', {
      contentType: 'application/json',
      body: JSON.stringify(report),
    });
    console.info('pilot', report);
    await page.getByRole('button', { name: 'Freigabe entziehen' }).click();
    await expect(page.getByText(/Auftrag erteilt/)).toHaveCount(0);
  } finally {
    if (server.connected) server.disconnect();
  }
});
