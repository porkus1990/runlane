import { z } from 'zod';
import { invalid, unavailable, denied, type Client } from './http.ts';
import type { Source } from './sources.ts';
import { azureSource } from './azure.ts';

// Scope is part of the credential, never supplied by a card or an agent.
const nonempty = z.string().trim().min(1);
const keyPattern = /^[a-zA-Z0-9_-]{1,120}$/;
const numeric = /^[1-9]\d{0,30}$/;
const text = z
  .string()
  .nullish()
  .transform((s) => s ?? '');
const record = z.record(z.string(), z.unknown());
const scalar = z.union([z.number().int().safe(), nonempty]).transform(String);
const same = (actual: unknown, expected: string) => {
  if (actual !== expected) throw denied();
};
const plain = (s: string) =>
  s
    .replace(/\b\S+@\S+\.\S+/g, '[…]')
    .replace(/https?:\/\/\S+/gi, '[…]')
    .replace(/\+?\d[\d ()-]{7,}\d/g, '[…]');
export async function selectedSource(client: Client, key: string): Promise<Source> {
  const { conn, call, tenant } = client;
  if (conn.type === 'azure_devops') return azureSource(client, key);
  const scope = String(conn.config['scope'] ?? '');
  if (!keyPattern.test(scope)) throw invalid();
  const ticket = (title: string, body: string, version: string, url: string): Source => ({
    id: key,
    key,
    title,
    body,
    version,
    url,
  });
  if (conn.type === 'stripe') {
    if (!/^in_[A-Za-z0-9]{1,80}$/.test(key)) throw invalid();
    const account = z.object({ id: nonempty }).parse(await call('/account'));
    same(account.id, scope);
    const invoice = z
      .object({
        id: nonempty,
        object: z.literal('invoice'),
        livemode: z.literal(false),
        status: z.enum(['open', 'paid', 'draft', 'uncollectible', 'void']),
        amount_due: z.number().int().safe().nonnegative(),
        currency: z.string().regex(/^[a-z]{3}$/),
      })
      .parse(await call('/invoices/' + key));
    same(invoice.id, key);
    return ticket(
      'Stripe · ' + invoice.id,
      JSON.stringify({
        status: invoice.status,
        amount_due: invoice.amount_due,
        currency: invoice.currency,
      }),
      invoice.status,
      'https://dashboard.stripe.com/' + scope + '/test/invoices/' + key,
    );
  }
  if (conn.type === 'figma') {
    if (!/^\d{1,20}:\d{1,20}$/.test(key)) throw invalid();
    const data = z
      .object({ version: nonempty, nodes: record })
      .parse(await call('/files/' + scope + '/nodes?ids=' + encodeURIComponent(key) + '&depth=2'));
    const node = z
      .object({
        document: z.object({
          id: nonempty,
          name: nonempty,
          type: z.enum(['FRAME', 'COMPONENT', 'INSTANCE', 'COMPONENT_SET']),
          absoluteBoundingBox: z.object({
            width: z.number().positive(),
            height: z.number().positive(),
          }),
          children: z.array(z.object({ id: nonempty, name: nonempty, type: nonempty })).default([]),
        }),
      })
      .parse(data.nodes[key]).document;
    same(node.id, key);
    return {
      ...ticket(
        node.name,
        JSON.stringify({ type: node.type, ...node.absoluteBoundingBox, layers: node.children }),
        data.version,
        'https://www.figma.com/design/' + scope + '?node-id=' + key.replace(':', '-'),
      ),
      privateText: true,
    };
  }
  if (!keyPattern.test(key)) throw invalid();
  if (conn.type === 'asana') {
    if (!numeric.test(key)) throw invalid();
    const { data } = z
      .object({
        data: z.object({
          gid: nonempty,
          name: nonempty,
          notes: text,
          modified_at: nonempty,
          projects: z.array(z.object({ gid: nonempty })),
        }),
      })
      .parse(await call('/tasks/' + key + '?opt_fields=gid,name,notes,modified_at,projects.gid'));
    same(data.gid, key);
    if (!data.projects.some((p) => p.gid === scope)) throw denied();
    return ticket(
      data.name,
      data.notes,
      data.modified_at,
      'https://app.asana.com/0/' + scope + '/' + key,
    );
  }
  if (conn.type === 'clickup') {
    const data = z
      .object({
        id: nonempty,
        name: nonempty,
        description: text,
        date_updated: nonempty,
        list: z.object({ id: nonempty }),
        status: z.object({ status: nonempty }),
      })
      .parse(await call('/task/' + key));
    same(data.id, key);
    same(data.list.id, scope);
    return ticket(
      data.name,
      [data.status.status, data.description].join('\n'),
      data.date_updated,
      'https://app.clickup.com/t/' + key,
    );
  }
  if (conn.type === 'trello') {
    const data = z
      .object({
        id: nonempty,
        idBoard: nonempty,
        name: nonempty,
        desc: text,
        dateLastActivity: nonempty,
        shortLink: nonempty,
        closed: z.boolean(),
      })
      .parse(
        await call('/cards/' + key + '?fields=name,desc,idBoard,dateLastActivity,shortLink,closed'),
      );
    same(data.id, key);
    same(data.idBoard, scope);
    if (!keyPattern.test(data.shortLink)) throw unavailable();
    return ticket(
      data.name,
      data.closed ? '[archived]\n' + data.desc : data.desc,
      data.dateLastActivity,
      'https://trello.com/c/' + data.shortLink,
    );
  }
  if (!tenant || !numeric.test(key)) throw invalid();
  if (conn.type === 'confluence') {
    const data = z
      .object({
        id: scalar,
        spaceId: scalar,
        title: nonempty,
        version: z.object({ number: scalar }),
        body: z.object({ atlas_doc_format: z.object({ value: nonempty }) }),
      })
      .parse(await call('/pages/' + key + '?body-format=atlas_doc_format'));
    same(data.id, key);
    same(data.spaceId, scope);
    const blocks: string[] = [];
    function visit(node: unknown, depth: number) {
      if (depth > 32) throw unavailable();
      const item = record.parse(node);
      if (item.type === 'text') {
        blocks.push(z.string().parse(item.text));
        return;
      }
      if (
        ![
          'doc',
          'paragraph',
          'heading',
          'bulletList',
          'orderedList',
          'listItem',
          'table',
          'tableRow',
          'tableCell',
          'tableHeader',
          'codeBlock',
          'hardBreak',
        ].includes(String(item.type))
      ) {
        blocks.push('[…]');
        return;
      }
      if (Array.isArray(item.content)) for (const child of item.content) visit(child, depth + 1);
      blocks.push('\n');
    }
    visit(JSON.parse(data.body.atlas_doc_format.value), 0);
    return {
      ...ticket(
        data.title,
        blocks.join('').trim(),
        data.version.number,
        'https://' + tenant + '.atlassian.net/wiki/pages/viewpage.action?pageId=' + key,
      ),
      privateText: true,
    };
  }
  if (conn.type === 'zendesk' || conn.type === 'freshdesk') {
    const raw = await call('/tickets/' + key + (conn.type === 'zendesk' ? '.json' : ''));
    const item = z
      .object({
        id: scalar,
        group_id: scalar,
        subject: nonempty,
        updated_at: nonempty,
        status: scalar,
      })
      .parse(conn.type === 'zendesk' ? record.parse(raw).ticket : raw);
    same(item.id, key);
    same(item.group_id, scope);
    // No conversation history, customer profile, attachments or recipient addresses.
    return ticket(
      plain(item.subject),
      'Status ' + item.status,
      item.updated_at,
      'https://' + tenant + '.' + conn.type + '.com/agent/tickets/' + key,
    );
  }
  if (conn.type === 'hubspot') {
    const portal = record.parse(await call('/account-info/v3/details'));
    same(scalar.parse(portal.portalId), tenant);
    const deal = z
      .object({
        id: scalar,
        updatedAt: nonempty,
        properties: z.object({ pipeline: nonempty, dealname: nonempty, dealstage: nonempty }),
      })
      .parse(
        await call('/crm/v3/objects/deals/' + key + '?properties=dealname,pipeline,dealstage'),
      );
    same(deal.id, key);
    same(deal.properties.pipeline, scope);
    return ticket(
      plain(deal.properties.dealname),
      deal.properties.dealstage,
      deal.updatedAt,
      'https://app.hubspot.com/contacts/' + tenant + '/record/0-3/' + key,
    );
  }
  throw invalid();
}
