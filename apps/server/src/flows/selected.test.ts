import { test, expect } from 'vitest';
import { selectedEndpoint, selectedConfig } from '../connections/selected.ts';
import { selectedSource } from './selected.ts';
import type { Client } from './http.ts';

const clean = { scope: '123', tenant: '1001', email: 'team@example.org' };
const cfg = (name: string) => selectedConfig(name, { ...clean, password: 'neverStored' });
const cases = [
  [
    'figma',
    '1:2',
    {
      version: 'a1',
      nodes: {
        '1:2': {
          document: {
            name: 'Mobile',
            type: 'FRAME',
            id: '1:2',
            absoluteBoundingBox: { width: 390, height: 844 },
            secret: 'not-exported',
          },
        },
      },
    },
    'Mobile',
    'api.figma.com',
  ],
  [
    'trello',
    '12',
    {
      idBoard: '123',
      id: '12',
      name: 'Card',
      desc: 'Text',
      dateLastActivity: 'v1',
      shortLink: 'test',
      closed: false,
    },
    'Card',
    'api.trello.com',
  ],
  [
    'asana',
    '12',
    {
      data: {
        gid: '12',
        name: 'Task',
        notes: 'Example',
        modified_at: 'v1',
        projects: [{ gid: '123' }, { gid: '456' }],
      },
    },
    'Task',
    'app.asana.com',
  ],
  [
    'clickup',
    '12',
    {
      id: '12',
      name: 'Task',
      list: { id: '123' },
      description: 'Example',
      date_updated: 'v1',
      status: { status: 'open' },
    },
    'Task',
    'api.clickup.com',
  ],
  [
    'confluence',
    '12',
    {
      id: '12',
      spaceId: '123',
      title: 'Knowledge',
      version: { number: 3 },
      body: {
        atlas_doc_format: {
          value: JSON.stringify({
            type: 'doc',
            content: [
              { type: 'text', text: 'Hi' },
              { type: 'embed', url: 'not-exported' },
            ],
          }),
        },
      },
    },
    'Knowledge',
    '1001.atlassian.net',
  ],
  [
    'zendesk',
    '12',
    {
      ticket: {
        id: 12,
        group_id: 123,
        subject: 'Issue user@example.org',
        status: 'open',
        updated_at: 'v1',
        description: 'not-exported',
      },
    },
    'Issue […]',
    '1001.zendesk.com',
  ],
  [
    'freshdesk',
    '12',
    {
      id: 12,
      group_id: 123,
      subject: 'Issue user@example.org',
      status: 2,
      updated_at: 'v1',
      requester_id: 'not-exported',
    },
    'Issue […]',
    '1001.freshdesk.com',
  ],
  [
    'hubspot',
    '12',
    {
      id: '12',
      updatedAt: 'v1',
      properties: { dealname: 'Deal', dealstage: 'open', pipeline: '123', address: 'not-exported' },
    },
    'Deal',
    'api.hubapi.com',
  ],
] as const;
test.each(cases)(
  '%s keeps selected object inside read-only scope',
  async (type, key, response, name, host) => {
    const client = {
      conn: { type, config: cfg(type) },
      tenant: '1001',
      call: async (path: string) =>
        path === '/account-info/v3/details' ? { portalId: 1001 } : response,
    } as unknown as Client;
    const endpoint = selectedEndpoint(type, cfg(type), 'abcdefgh:syntheticsecret');
    expect(new URL(endpoint.url).host).toBe(host);
    expect(endpoint.probe).not.toContain('syntheticsecret');
    expect(client.conn.config).not.toHaveProperty('password');
    const item = await selectedSource(client, key);
    expect(item.title).toEqual(name);
    expect(JSON.stringify(item)).not.toContain('not-exported');
    await expect(selectedSource(client, '../other')).rejects.toThrow();
    if (type === 'figma') await expect(selectedSource(client, '1:3')).rejects.toThrow();
    else
      await expect(
        selectedSource(
          { ...client, conn: { ...client.conn, config: { ...client.conn.config, scope: '987' } } },
          key,
        ),
      ).rejects.toThrow();
  },
);
test('rejects unsafe destinations and malformed credentials', () => {
  for (const type of ['confluence', 'zendesk', 'freshdesk', 'hubspot'])
    expect(() => selectedConfig(type, { ...clean, tenant: 'evil.example.org' })).toThrow();
  expect(() => selectedEndpoint('trello', cfg('trello'), 'not-a-pair')).toThrow();
  expect(() => selectedConfig('clickup', { scope: './test' })).toThrow();
});
