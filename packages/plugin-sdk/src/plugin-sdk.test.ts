import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, test } from 'vitest';
import { loadManifest, ManifestError, toolId } from './manifest.ts';
import { createPlugin } from './scaffold.ts';
import { connectPlugin } from './testing.ts';
import { frameDocument } from './ui-bridge.ts';
import { plugin } from '../../../plugins/_template/src/tools.ts';

const template = fileURLToPath(new URL('../../../plugins/_template', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'runlane-sdk-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let count = 0;
function variant(patch: Record<string, unknown>): string {
  const dir = join(tmp, `v${count++}`);
  cpSync(template, dir, { recursive: true, filter: (f) => !f.endsWith('node_modules') });
  const file = join(dir, 'runlane.plugin.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...manifest, ...patch }));
  return dir;
}
const problems = (dir: string): string => {
  try {
    loadManifest(dir);
    return '';
  } catch (error) {
    return (error as ManifestError).problems.join(' ');
  }
};

describe('manifest', () => {
  test('the template is valid and matches its server', async () => {
    const { manifest, digest } = loadManifest(template);
    expect(digest).toHaveLength(64);
    const client = await connectPlugin(plugin);
    const { tools } = await client.listTools();
    // The internal bridge tools of the connectors are not part of the manifest.
    const names = tools.map((t) => t.name).filter((n) => !n.startsWith('runlane_sync_'));
    expect(names.sort()).toEqual(Object.keys(manifest.tools).sort());
    expect(tools.map((t) => t.name)).toContain('runlane_sync_start');
    expect(await client.callTool({ name: 'template.hello', arguments: { name: 'Max' } })).toEqual(
      expect.objectContaining({ content: [{ type: 'text', text: 'Hallo Max!' }] }),
    );
    await client.close();
  });

  test.each([
    [{ runlane: '>=2' }, 'braucht Runlane'],
    [{ runlane: 'soon' }, 'kein Versionsbereich'],
    [{ trusted: true }, 'trusted'],
    [{ mcp: undefined }, '„mcp“ fehlt'],
    [{ mcp: { command: 'node', env: { NODE_OPTIONS: 'x' } } }, 'nicht erlaubt'],
    [{ mcp: { command: 'node', env: { RUNLANE_MASTER_KEY: 'x' } } }, 'nicht erlaubt'],
    [{ mcp: { command: 'node', env: { RUNLANE_MASTER_KEY: 'x' } } }, 'nicht erlaubt'],
    [{ mcp: { command: 'node', env: { T: '${env.HOME}' } } }, 'Unbekannter Platzhalter'],
    [{ mcp: { command: 'node', env: { T: '${connection.google.secret}' } } }, 'ohne Eintrag'],
    [{ tools: { a: { effect: 'read' }, 'template.a': { effect: 'external' } } }, 'doppelt'],
    [{ tools: { a: {} } }, 'effect'],
    [{ ui: [{ slot: 'page', entry: '../x.js' }] }, 'außerhalb'],
  ])('rejects %j', (patch, message) => {
    expect(problems(variant(patch))).toContain(message);
  });

  test('a symlink must not lead out of the plugin', () => {
    const dir = variant({ ui: [{ slot: 'page', entry: './link.js' }] });
    writeFileSync(join(tmp, 'outside.js'), '');
    symlinkSync(join(tmp, 'outside.js'), join(dir, 'link.js'));
    expect(problems(dir)).toContain('außerhalb');
  });

  test('tool ids carry the plugin prefix once', () => {
    expect(toolId('gmail', 'send')).toBe('gmail.send');
    expect(toolId('gmail', 'gmail.send')).toBe('gmail.send');
  });
});

test('plugin new copies the template under the new id', () => {
  const plugins = join(tmp, 'plugins');
  cpSync(template, join(plugins, '_template'), {
    recursive: true,
    filter: (f) => !f.endsWith('node_modules'),
  });
  const dir = createPlugin(plugins, 'my-calendar');
  const { manifest } = loadManifest(dir);
  expect(manifest.id).toBe('my-calendar');
  expect(Object.keys(manifest.tools)).toEqual(['my-calendar.hello', 'my-calendar.publish']);
  expect(readFileSync(join(dir, 'package.json'), 'utf8')).toContain('@runlane/plugin-my-calendar');
  expect(readFileSync(join(dir, 'src/tools.ts'), 'utf8')).toContain("'my-calendar.hello'");
  expect(() => createPlugin(plugins, 'my-calendar')).toThrow('gibt es schon');
  expect(() => createPlugin(plugins, '../x')).toThrow('Ungültige Kennung');
});

test('the frame document has no network and keeps scripts inside their element', () => {
  const html = frameDocument('const a = "</script><img src=x>";');
  expect(html).toContain("default-src 'none'");
  expect(html).toContain('color-scheme: light;');
  expect(html).toContain('<\\/script><img');
  expect(html.match(/<\/script>/g)).toHaveLength(2);
});
