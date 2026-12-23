/** The owner releases plugin tools and connections per project. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';

const template = fileURLToPath(new URL('../plugins/_template', import.meta.url));
const TOOL = 'release-demo.template.hello';

test.use({ storageState: signedIn });

test('a tool and its connection are released in the project settings and revoked again', async ({
  page,
}) => {
  const tmp = mkdtempSync(join(tmpdir(), 'runlane-release-'));
  const dir = join(tmp, 'release-demo');
  cpSync(template, dir, { recursive: true, filter: (file) => !file.endsWith('node_modules') });
  const file = join(dir, 'runlane.plugin.json');
  writeFileSync(
    file,
    JSON.stringify({
      ...(JSON.parse(readFileSync(file, 'utf8')) as object),
      id: 'release-demo',
      name: 'Freigabe-Beispiel',
      sync: undefined,
      permissions: [],
      connections: [{ type: 'demo_api', scopes: [] }],
      mcp: {
        command: 'node',
        args: ['./src/mcp.ts'],
        env: { TOKEN: '${connection.demo_api.secret}' },
      },
    }),
  );
  await page.goto('/');
  const post = async (url: string, data: object) => {
    const response = await page.request.post(url, { data });
    expect(response.ok(), `${url} ${await response.text()}`).toBeTruthy();
    return response.json();
  };
  const origin = { source: 'local-path', location: dir };
  const { plugin } = await post('/api/plugins/preview', origin);
  await post('/api/plugins', origin);
  await post('/api/plugins/release-demo/enable', {
    digest: plugin.digest,
    permissions: plugin.permissions,
  });
  const { connection } = await post('/api/connections', {
    type: 'demo_api',
    name: 'Beispielkonto',
    secret: 'synthetic-demo-secret',
    config: {},
  });
  try {
    const { project } = await post('/api/projects', { name: 'Freigabeprojekt', slug: 'release' });
    const grant = async () => {
      const board = await (await page.request.get('/api/projects/release/board')).json();
      return board.project.defaults.plugin_grant;
    };
    await page.goto('/projects/release');
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Einstellungen', exact: true })
      .click();
    const section = page.getByRole('region', { name: 'Plugin-Freigabe' });
    await section.getByLabel(TOOL).check();
    await section.getByLabel('Beispielkonto').check();
    await section.getByRole('button', { name: 'Freigabe speichern' }).click();
    await expect(section.getByRole('status')).toHaveText('Gespeichert.');
    expect(await grant()).toEqual({ tools: [TOOL], connections: [connection.id] });

    await section.getByLabel(TOOL).uncheck();
    await section.getByLabel('Beispielkonto').uncheck();
    await section.getByRole('button', { name: 'Freigabe speichern' }).click();
    await expect.poll(grant).toBeUndefined();
    expect(project.id).toBeTruthy();
  } finally {
    await page.request.delete(`/api/connections/${connection.id}`);
    await page.request.delete('/api/plugins/release-demo');
    rmSync(tmp, { recursive: true, force: true });
  }
});
