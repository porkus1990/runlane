import { expect, type Page, type TestInfo } from '@playwright/test';

// Count real browser requests and deliberate operator actions separately from fixture setup.
export function measure(page: Page, info: TestInfo, expectedCommands = 1) {
  const requests: string[] = [];
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname;
    if (path.startsWith('/api/')) requests.push(req.method() + ' ' + path);
  });
  return async (actions: number) => {
    const moves = requests.filter((path) => path.endsWith('/move'));
    const commands = requests.filter(
      (path) => path.startsWith('POST ') && path.endsWith('/automation'),
    );
    const report = {
      actions,
      apiRequests: requests.length,
      moves: moves.length,
      commands: commands.length,
      externalCostUsd: 0,
    };
    await info.attach('pilot.json', {
      contentType: 'application/json',
      body: JSON.stringify(report),
    });
    console.info('pilot', report);
    expect(moves).toHaveLength(0);
    expect(commands).toHaveLength(expectedCommands);
  };
}
