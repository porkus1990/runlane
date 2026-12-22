import { z } from 'zod';
import type { Actor } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { client, digest, invalid, stale, unavailable, type Client } from './http.ts';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,180}$/);
const required = z.string().trim().min(1);
const issueId = /^[a-z][a-z0-9_]{0,64}-[1-9][0-9]*$/i;
const rich = z.array(z.object({ plain_text: z.string() }));
const prop = z.object({ title: rich.optional() });
const line = (items: z.infer<typeof rich>) => items.map((t) => t.plain_text).join('');
const notionPage = z.object({
  id,
  last_edited_time: required,
  properties: z.record(z.string(), prop),
  archived: z.boolean(),
  in_trash: z.boolean().optional(),
});
const file = z.object({
  id,
  version: required,
  name: required,
  mimeType: required,
  trashed: z.boolean(),
});

function textTree(node: unknown, depth = 0): string {
  if (depth > 32 || !node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map((item) => textTree(item, depth + 1)).join('');
  const obj = node as Record<string, unknown>;
  if (typeof obj.text === 'string') return obj.text;
  if (obj.type === 'hardBreak') return '\n';
  if (obj.textRun) return textTree(obj.textRun, depth + 1);
  if (obj.paragraph) return textTree(obj.paragraph, depth + 1);
  if (obj.table) return textTree(obj.table, depth + 1);
  if (typeof obj.content === 'string') return obj.content;
  return (
    textTree(obj.content ?? obj.elements ?? obj.tableRows ?? obj.tableCells, depth + 1) +
    (obj.type === 'paragraph' ? '\n' : '')
  );
}

export type Source = {
  id: string;
  key: string;
  version: string;
  title: string;
  body: string;
  url: string;
  privateText?: boolean;
};

async function read({ call, conn, tenant }: Client, key: string): Promise<Source> {
  if (!id.safeParse(key).success) throw invalid();
  switch (conn.type) {
    case 'linear': {
      if (!issueId.test(key) && !z.uuid().safeParse(key)) throw invalid();
      const data = await call('', {
        body: {
          query:
            'query RunlaneIssue($id:String!){issue(id:$id){id identifier title description url updatedAt state{name}}}',
          variables: { id: key },
        },
      });
      const {
        data: { issue: i },
      } = z
        .object({
          errors: z.array(z.unknown()).max(0).optional(),
          data: z.object({
            issue: z.object({
              id,
              identifier: id,
              title: required,
              description: z.string().nullish(),
              url: z.string().regex(/^https:\/\/linear\.app\//),
              updatedAt: required,
              state: z.object({ name: required }),
            }),
          }),
        })
        .parse(data);
      return {
        id: i.id,
        key: i.identifier,
        version: i.updatedAt,
        title: i.title,
        body: i.state.name + '\n\n' + (i.description ?? ''),
        url: i.url,
      };
    }
    case 'jira': {
      if (!issueId.test(key) && !/^\d+$/.test(key)) throw invalid();
      const i = z
        .object({
          id,
          key: id,
          fields: z.object({
            summary: required,
            updated: required,
            status: z.object({ name: required }),
            description: z.unknown(),
          }),
        })
        .parse(await call('/issue/' + key + '?fields=summary,description,status,updated'));
      return {
        id: i.id,
        key: i.key,
        version: i.fields.updated,
        title: i.fields.summary,
        body: i.fields.status.name + '\n\n' + textTree(i.fields.description),
        url: 'https://' + tenant + '.atlassian.net/browse/' + i.key,
      };
    }
    case 'sentry': {
      if (!/^\d+$/.test(key)) throw invalid();
      const i = z
        .object({
          id,
          shortId: id,
          title: required,
          lastSeen: required,
          count: z.union([z.number(), z.string()]),
          status: required,
          permalink: z.string().regex(/^https:\/\/(?:[a-z0-9-]+\.)?sentry\.io\//),
          lastRelease: z.object({ version: required }).nullish(),
        })
        .parse(await call('/issues/' + key + '/'));
      // Do not import stack traces, events, request data, cookies or user records.
      return {
        id: i.id,
        key: i.shortId,
        title: i.title.replace(/\b\S+@\S+\.\S+/g, '[…]'),
        version: i.lastSeen,
        body: [i.status, '× ' + i.count, 'Release ' + (i.lastRelease?.version ?? '—')].join('\n'),
        url: i.permalink,
      };
    }
    case 'notion': {
      if (!/^[a-f0-9]{32}$/i.test(key.replaceAll('-', ''))) throw invalid();
      const page = async () => notionPage.parse(await call('/pages/' + key));
      const p = await page();
      if (p.archived || p.in_trash) throw unavailable();
      const title = Object.values(p.properties).find((field) => field.title)?.title;
      const text: string[] = [];
      let cursor: string | undefined;
      for (let index = 0; index < 10; index++) {
        const blocks = z
          .object({
            results: z.array(z.record(z.string(), z.unknown())),
            has_more: z.boolean(),
            next_cursor: z.string().nullable(),
          })
          .parse(
            await call(
              '/blocks/' +
                p.id +
                '/children?page_size=100' +
                (cursor ? '&start_cursor=' + encodeURIComponent(cursor) : ''),
            ),
          );
        for (const block of blocks.results) {
          const data = z.object({ rich_text: rich }).safeParse(block[String(block.type)]);
          if (data.success) text.push(line(data.data.rich_text));
        }
        if (!blocks.has_more) break;
        if (!blocks.next_cursor || index === 9) throw unavailable();
        cursor = blocks.next_cursor;
      }
      if (digest(p) !== digest(await page())) throw stale();
      return {
        id: p.id,
        key: p.id,
        version: p.last_edited_time,
        title: line(title ?? []) || 'Notion',
        body: text.join('\n'),
        url: 'https://www.notion.so/' + p.id.replaceAll('-', ''),
        privateText: true,
      };
    }
    case 'google':
    case 'googledrive': {
      const metadata = async () =>
        file.parse(
          await call(
            '/files/' + key + '?fields=id,name,mimeType,version,trashed&supportsAllDrives=true',
          ),
        );
      const item = await metadata();
      if (item.trashed || item.id !== key) throw unavailable();
      let body: string;
      if (item.mimeType === 'application/vnd.google-apps.document') {
        const doc = z
          .object({ documentId: id, body: z.object({ content: z.array(z.unknown()) }) })
          .parse(await call('/documents/' + key, { docs: true }));
        if (doc.documentId !== key) throw unavailable();
        body = textTree(doc.body);
      } else if (['text/plain', 'text/markdown', 'text/csv'].includes(item.mimeType)) {
        body = z
          .string()
          .parse(await call('/files/' + key + '?alt=media&supportsAllDrives=true', { text: true }));
      } else throw unavailable();
      if (digest(item) !== digest(await metadata())) throw stale();
      return {
        id: item.id,
        key: item.id,
        version: item.version,
        title: item.name,
        body,
        url: 'https://drive.google.com/open?id=' + item.id,
        privateText: true,
      };
    }
    default:
      throw invalid();
  }
}

export async function source(ctx: AppContext, connection: string, actor: Actor, key: string) {
  const c = client(ctx, connection, actor);
  try {
    const item = await read(c, key);
    c.fresh();
    const clean = (s: string) =>
      ctx.redactor
        .redact(s)
        .replace(/([?&][\w.-]+=)[^\s&]+/g, '$1[…]')
        .replace(/\b(Bearer|password|token|secret|api[_-]?key)\s*[:= ]\s*\S+/gi, '$1 […]');
    if (item.body.length > 80000 || item.version.length > 160) throw unavailable();
    const url = new URL(item.url);
    if (url.username || url.password || url.port || url.hash || (!item.privateText && url.search))
      throw unavailable();
    return {
      ...item,
      body: clean(item.body).trim(),
      title: clean(item.title).replace(/\s+/g, ' ').slice(0, 250),
      version: clean(item.version),
      provider: c.conn.type,
      stamp: c.stamp,
      tenant: c.tenant ?? '',
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw unavailable();
  }
}
