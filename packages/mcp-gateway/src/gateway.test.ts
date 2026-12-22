import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, test } from 'vitest';
import type { ApprovalLevel } from '@werkbank/shared';
import type { ApprovalRequest, ApprovalRequester } from './approvals.ts';
import type { CallRecord } from './call-log.ts';
import type { GatewayConfig } from './config.ts';
import { createGateway, type Gateway } from './gateway.ts';
import { callHash } from './hash.ts';
import { hardLock } from './locks.ts';
import { describeTool, needsApproval } from './policy.ts';

const template = fileURLToPath(new URL('../../../plugins/_template', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'werkbank-gateway-'));
const open: { close(): Promise<void> }[] = [];
afterAll(async () => {
  for (const item of open) await item.close();
  rmSync(tmp, { recursive: true, force: true });
});

function config(patch: Partial<GatewayConfig> = {}): GatewayConfig {
  return {
    run_id: 'run-1',
    card_id: null,
    approval_level: 'external',
    tools: ['template.hello', 'template.publish'],
    log_file: null,
    plugins: [
      {
        id: 'template',
        dir: template,
        builtin: false,
        server: { command: 'node', args: ['./src/mcp.ts'], env: { PLUGIN_TOKEN: 'sekret-12345' } },
        tools: {
          'template.hello': { effect: 'read' },
          'template.publish': { effect: 'external', approval_preview: 'json' },
        },
      },
    ],
    ...patch,
  };
}

async function start(
  patch: Partial<GatewayConfig> = {},
  approvals?: ApprovalRequester,
  records: CallRecord[] = [],
  reserveExternal?: (tool: string, fingerprint: string) => () => void,
): Promise<Client> {
  const gateway: Gateway = await createGateway({
    config: config(patch),
    approvals: approvals ?? null,
    ...(reserveExternal ? { reserveExternal } : {}),
    log: (record) => records.push(record),
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await gateway.server().connect(serverSide);
  const client = new Client({ name: 'agent', version: '1' });
  await client.connect(clientSide);
  open.push(gateway, client);
  return client;
}

const text = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text;

describe('policy', () => {
  const tools = { 'p.read': { effect: 'read' as const }, send: { effect: 'external' as const } };

  test('a Gmail write declared as approval-required remains gated under level none', () => {
    const info = describeTool(
      'gmail',
      { send: { effect: 'external', approval_required: true } },
      'send',
    );
    expect(needsApproval('none', info)).toBe(true);
    const mail = { to: ['fixture@example.org'], subject: 'Fixture', body: 'Fixture' };
    expect(callHash('gmail', 'gmail.send', mail, 'old-grant')).not.toBe(
      callHash('gmail', 'gmail.send', mail, 'new-grant'),
    );
  });

  test('matches names with and without prefix; unknown tools are external', () => {
    expect(describeTool('p', tools, 'read')).toMatchObject({ id: 'p.read', effect: 'read' });
    expect(describeTool('p', tools, 'p.send')).toMatchObject({ id: 'p.send', known: false });
    expect(describeTool('p', tools, 'send')).toMatchObject({ id: 'p.send', known: true });
    expect(describeTool('p', tools, 'toString')).toMatchObject({
      effect: 'external',
      known: false,
    });
  });

  test.each<[ApprovalLevel, boolean, boolean, boolean]>([
    ['none', false, false, true],
    ['external', false, true, true],
    ['plan', false, true, true],
    ['every_step', true, true, true],
  ])('level %s: read %s, external %s, unknown %s', (level, read, external, unknown) => {
    expect(needsApproval(level, describeTool('p', tools, 'read'))).toBe(read);
    expect(needsApproval(level, describeTool('p', tools, 'send'))).toBe(external);
    expect(needsApproval(level, describeTool('p', tools, 'other'))).toBe(unknown);
  });
});

describe('gateway', () => {
  test('lists only released tools under names a model accepts', async () => {
    const client = await start({ tools: ['template.hello'] });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['template_hello']);
    expect(tools[0]!.inputSchema.properties).toHaveProperty('name');
  });

  test('refuses a hidden tool and an external one without approval service', async () => {
    const records: CallRecord[] = [];
    const client = await start({ tools: ['template.publish'] }, undefined, records);
    const hidden = await client.callTool({ name: 'template_hello', arguments: { name: 'a' } });
    expect(hidden.isError).toBe(true);
    const denied = await client.callTool({ name: 'template_publish', arguments: { text: 'a' } });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain('keinen Freigabedienst');
    expect(records.map((r) => r.decision)).toEqual(['hidden', 'denied']);
  });

  test('a read tool runs and is logged', async () => {
    const records: CallRecord[] = [];
    const client = await start({}, undefined, records);
    const result = await client.callTool({ name: 'template_hello', arguments: { name: 'Max' } });
    expect(text(result)).toBe('Hallo Max!');
    expect(records).toEqual([
      expect.objectContaining({ tool: 'template.hello', decision: 'allowed', status: 'ok' }),
    ]);
  });

  test('reserves an external effect before forwarding and confirms only once', async () => {
    const order: string[] = [];
    const client = await start({ approval_level: 'none' }, undefined, [], (tool, key) => {
      if (order.length) throw new Error('Already reserved');
      order.push(tool, key);
      return () => order.push('confirmed');
    });
    const data = { text: 'hello' };
    await client.callTool({ name: 'template_hello', arguments: { name: 'Max' } });
    expect(order).toEqual([]);
    const msg = { name: 'template_publish', arguments: data };
    expect(text(await client.callTool(msg))).toContain('hello');
    expect(order).toEqual([
      'template.publish',
      callHash('template', 'template.publish', data),
      'confirmed',
    ]);
    expect(text(await client.callTool(msg))).toContain('Already reserved');
    expect(order).toHaveLength(3);
  });

  test('asks with the concrete call and uses the changed input; secrets are not logged', async () => {
    const asked: ApprovalRequest[] = [];
    const records: CallRecord[] = [];
    const client = await start(
      {},
      {
        request: async (request) => {
          asked.push(request);
          const input = { text: 'neu sekret-12345' };
          const hash = callHash('template', 'template.publish', input);
          return { decision: 'approved', input, hash };
        },
      },
      records,
    );
    const result = await client.callTool({ name: 'template_publish', arguments: { text: 'alt' } });
    expect(text(result)).toContain('neu');
    expect(asked[0]).toMatchObject({
      tool: 'template.publish',
      preview: 'json',
      input: { text: 'alt' },
    });
    expect(records[0]).toMatchObject({ decision: 'approved' });
    expect(JSON.stringify(records)).not.toContain('sekret-12345');
  });

  test.each<[string, ApprovalRequester]>([
    ['rejected', { request: async () => ({ decision: 'rejected', note: 'Nein.' }) }],
    ['expired', { request: async () => ({ decision: 'expired' }) }],
    ['broken', { request: () => Promise.reject(new Error('Server weg')) }],
  ])('does not execute when the approval is %s', async (_name, approvals) => {
    const client = await start({}, approvals);
    const result = await client.callTool({ name: 'template_publish', arguments: { text: 'a' } });
    expect(result.isError).toBe(true);
  });

  test('runs nothing that differs from what was approved', async () => {
    const client = await start(
      {},
      {
        request: async () => ({
          decision: 'approved',
          hash: callHash('template', 'template.publish', { text: 'gezeigt' }),
        }),
      },
    );
    const result = await client.callTool({ name: 'template_publish', arguments: { text: 'b' } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('passt nicht');
  });

  test('a pending approval tells the agent to stop', async () => {
    const client = await start(
      {},
      { request: async () => ({ decision: 'pending', approval_id: 'a1' }) },
    );
    const result = await client.callTool({ name: 'template_publish', arguments: { text: 'a' } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('WERKBANK_APPROVAL_PENDING');
  });

  test('freigabe_ausfuehren runs the stored call, not one of the agent', async () => {
    const input = { text: 'freigegeben' };
    const approved = {
      decision: 'approved' as const,
      plugin_id: 'template',
      tool: 'template.publish',
      input,
      hash: callHash('template', 'template.publish', input),
    };
    const answers = [approved, { ...approved, input: { text: 'anders' } }];
    const client = await start(
      {},
      { request: async () => ({ decision: 'rejected' }), take: async () => answers.shift()! },
    );
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain('freigabe_ausfuehren');
    const call = { name: 'freigabe_ausfuehren', arguments: { approval_id: 'a1' } };
    expect(text(await client.callTool(call))).toContain('freigegeben');
    expect((await client.callTool(call)).isError).toBe(true);
  });

  test('hard locks hold at level none, without asking', async () => {
    const lock = (id: string, input = {}) => hardLock(id, 'external', input);
    for (const id of [
      'github.merge_pull_request',
      'gitlab.acceptMergeRequest_merge',
      'github.delete_repository',
      'github.update_branch_protection',
      'github.add_collaborator',
      'shop.create_checkout_session',
      'bank.send_payment',
    ]) {
      expect(lock(id), id).not.toBeNull();
    }
    expect(lock('git.push', { force: true })).not.toBeNull();
    expect(lock('github.create_or_update_file', { branch: 'refs/heads/main' })).not.toBeNull();
    for (const id of ['gmail.send', 'github.create_issue', 'contacts.merge_contacts']) {
      expect(lock(id), id).toBeNull();
    }
    expect(hardLock('bank.list_payments', 'read', {})).toBeNull();
  });

  test('a plugin that does not start leaves the others usable', async () => {
    const [good] = config().plugins;
    const client = await start({
      plugins: [
        { ...good!, id: 'kaputt', server: { command: 'node', args: ['x.js'], env: {} } },
        good!,
      ],
    });
    expect((await client.listTools()).tools).toHaveLength(2);
  });

  test('writes the call log', async () => {
    const logFile = join(tmp, 'calls', 'run-1.jsonl');
    const gateway = await createGateway({ config: config({ log_file: logFile }) });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await gateway.server().connect(serverSide);
    const client = new Client({ name: 'agent', version: '1' });
    await client.connect(clientSide);
    open.push(gateway, client);
    await client.callTool({ name: 'template_hello', arguments: { name: 'Max' } });
    const denied = await client.callTool({ name: 'template_publish', arguments: { text: 'a' } });
    expect(denied.isError).toBe(true);
    const lines = readFileSync(logFile, 'utf8').trim().split('\n');
    expect(lines.map((line) => (JSON.parse(line) as CallRecord).decision)).toEqual([
      'allowed',
      'denied',
    ]);
  });
});

describe('results (AP 6.7)', () => {
  test('known secrets are removed before the agent sees them', async () => {
    const gateway = await createGateway({
      config: config(),
      log: () => {},
      redact: (value) => value.replaceAll('Ada', '[redacted]'),
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await gateway.server().connect(serverSide);
    const client = new Client({ name: 'agent', version: '1' });
    await client.connect(clientSide);
    open.push(gateway, client);

    const result = await client.callTool({
      name: 'template_hello',
      arguments: { name: 'Ada' },
    });
    expect(JSON.stringify(result)).not.toContain('Ada');
    expect(text(result)).toContain('[redacted]');
  });
});
