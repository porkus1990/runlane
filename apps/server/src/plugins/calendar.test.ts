import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { loadManifest } from '@runlane/plugin-sdk';
import { describeTool, needsApproval } from '../../../../packages/mcp-gateway/src/policy.ts';
import type { AppContext } from '../context.ts';
import { createPluginRuntime, toolStillGranted } from './runtime.ts';
import type { PluginService } from './service.ts';

const read = 'google-calendar.list_events';
const write = 'google-calendar.create_event';
const mail = 'gmail.search';
const calendarScope = 'https://www.googleapis.com/auth/calendar.events';

function plugin(path: string) {
  const dir = fileURLToPath(new URL(path, import.meta.url));
  const { manifest, digest } = loadManifest(dir, { builtin: true });
  return { manifest, dir, record: { source: 'builtin', config: { manifest_digest: digest } } };
}

test('read-only OAuth scopes exclude writes and Calendar disable leaves the same Gmail grant usable', () => {
  const calendar = plugin('../../../../plugins/google-calendar/');
  const gmail = plugin('../../../../plugins/gmail/');
  const scopes = [`${calendarScope}.readonly`, 'https://www.googleapis.com/auth/gmail.readonly'];
  const row = {
    id: 'fixture-google',
    type: 'google',
    name: 'fixture',
    status: 'ok',
    config: {},
    scopes,
    secret_ref: 'fixture-ref',
  };
  const ctx = {
    config: { publicUrl: 'http://127.0.0.1:1000', port: 1000, dataDir: '/tmp/unused' },
    connections: { get: () => row, list: () => [row] },
    repos: {
      access: { sharedProject: () => false },
      connections: { get: () => row },
      secrets: { get: () => ({ iv: 'fixture' }) },
      runs: { get: () => ({ status: 'running' }) },
    },
  } as unknown as AppContext;
  let enabled = true;
  const service = {
    active: (id: string) => (id === 'gmail' ? gmail : enabled ? calendar : undefined),
  } as unknown as PluginService;
  const runtime = createPluginRuntime(ctx, service);
  const run = () =>
    runtime.forRun({
      runId: 'fixture-run',
      cardId: null,
      tools: [read, write, mail],
      approvalLevel: 'none',
    }).config!;

  const first = run();
  expect(first.tools).toEqual([read, mail]);
  expect(toolStillGranted(first, read)).toBe(true);
  enabled = false;
  expect(toolStillGranted(first, read)).toBe(false);
  expect(toolStillGranted(first, mail)).toBe(true);
  expect(run().plugins.map(({ id }) => id)).toEqual(['gmail']);
  expect(row.scopes).toContain('https://www.googleapis.com/auth/gmail.readonly');

  for (const action of ['create_event', 'move_event', 'delete_event']) {
    expect(
      needsApproval('none', describeTool('google-calendar', calendar.manifest.tools, action)),
    ).toBe(true);
  }
});
