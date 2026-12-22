import { z } from 'zod';
import type { Actor } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { denied, digest, invalid, revision, stale, unavailable } from './http.ts';
import { extractDocument } from './word-reader.ts';
import type { Source } from './sources.ts';

const objectId = /^[a-zA-Z0-9_!-]{1,150}$/;
const drive = z.object({
  id: z.string(),
  webUrl: z.string().url(),
  sharepointIds: z.object({ siteId: z.string(), webId: z.string() }).optional(),
});
const metadata = z.object({
  id: z.string(),
  name: z.string().min(1).max(255),
  eTag: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[^\r\n]+$/),
  parentReference: z.object({ driveId: z.string(), id: z.string().optional() }),
  file: z.object({ mimeType: z.string() }),
  webUrl: z.string().url(),
  size: z.number().int().positive(),
  deleted: z.never().optional(),
  remoteItem: z.never().optional(),
  malware: z.never().optional(),
});

function sharepoint(url: string) {
  const u = new URL(url);
  if (
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    !/^[a-z0-9-]+\.sharepoint\.com$/.test(u.hostname)
  )
    throw denied();
  return u;
}

async function bounded(response: Response, max: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    if ([401, 403, 404].includes(response.status)) throw denied();
    if (response.status === 412) throw stale();
    if (response.status === 429)
      throw new AppError(429, 'common.rate_limited', 'Zu viele Versuche.');
    throw unavailable();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw unavailable();
    }
    chunks.push(value);
  }
}

// No listing, arbitrary path, sharing link or Graph-provided next page is accepted.
export async function graphFile(ctx: AppContext, connection: string, actor: Actor, key: string) {
  const conn = ctx.connections.get(connection);
  const config = conn.config;
  const site = config['site_id'];
  const sp = config['service'] === 'sharepoint';
  const [library, id, ...extra] = key.split(':');
  if (!id || !library || extra.length || !objectId.test(library) || !objectId.test(id))
    throw invalid();
  if (
    conn.type !== 'microsoft_graph' ||
    !config['grant_revision'] ||
    (!sp && config['service'] !== 'drive') ||
    actor !== 'user:' + config['owner_id']
  )
    throw denied();
  if (
    sp &&
    (library !== config['drive_id'] ||
      typeof site !== 'string' ||
      !/^[a-z0-9-]+\.sharepoint\.com,[a-f0-9-]{36},[a-f0-9-]{36}$/i.test(site))
  )
    throw denied();
  const stamp = revision(ctx, connection);
  const fresh = () => {
    if (revision(ctx, connection) !== stamp) throw stale();
  };
  const token = await ctx.connections.graphAccessToken(
    connection,
    { actor, purpose: 'flows.read_file' },
    [sp ? 'Sites.Selected' : 'Files.Read'],
  );
  const root = 'https://graph.microsoft.com/v1.0';
  const signal = AbortSignal.timeout(25000);
  const request = async (path: string, headers: Record<string, string> = {}) => {
    fresh();
    return ctx.fetcher(root + path, {
      signal,
      redirect: 'manual',
      headers: { Authorization: 'Bearer ' + token, ...headers },
    });
  };
  const json = async (path: string) =>
    JSON.parse((await bounded(await request(path), 64000)).toString('utf8')) as unknown;
  const base = sp ? '/drives/' + library : '/me/drive';
  const bound = drive.parse(await json(base + '?$select=id,webUrl,sharepointIds'));
  const host = sharepoint(bound.webUrl).hostname;
  if (
    bound.id !== library ||
    (sp &&
      (!bound.sharepointIds ||
        [host, bound.sharepointIds.siteId, bound.sharepointIds.webId].join(',').toLowerCase() !==
          String(site).toLowerCase()))
  )
    throw denied();
  const path = '/drives/' + library + '/items/' + id;
  const read = async () => {
    const file = metadata.parse(
      await json(
        path + '?$select=id,name,eTag,parentReference,file,size,webUrl,deleted,remoteItem,malware',
      ),
    );
    if (
      file.id !== id ||
      file.parentReference.driveId !== library ||
      sharepoint(file.webUrl).hostname !== host
    )
      throw denied();
    return file;
  };
  const file = await read();
  const word =
    sp &&
    /\.docx$/i.test(file.name) &&
    file.file.mimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const max = word ? 2_000_000 : 80_000;
  if (
    file.size > max ||
    (!word &&
      (!/\.(?:txt|csv|md|markdown)$/i.test(file.name) ||
        !/^(?:text\/(?:plain|csv|markdown|x-markdown)|application\/csv)$/i.test(
          file.file.mimeType,
        )))
  ) {
    throw new AppError(
      422,
      'flows.file_format',
      'Dateityp oder Dateigröße wird nicht unterstützt.',
    );
  }
  let content = await request(path + '/content', { 'If-Match': file.eTag });
  if (content.status === 302) {
    const location = content.headers.get('location');
    await content.body?.cancel();
    if (!location || sharepoint(location).hostname !== host) throw denied();
    fresh();
    // A temporary link is itself a credential. Never pass the bearer or return the link.
    content = await ctx.fetcher(location, { signal, redirect: 'error', credentials: 'omit' });
  }
  const bytes = await bounded(content, max);
  if (bytes.length !== file.size || digest(await read()) !== digest(file)) throw stale();
  const body = word
    ? await extractDocument(bytes)
    : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!body.trim() || body.includes('\0')) throw unavailable();
  fresh();
  const item: Source = {
    key,
    id: key,
    title: file.name,
    version: file.eTag,
    body,
    privateText: true,
    // Use the canonical item address only. The original web URL can contain a share token.
    url: root + path,
    graphFile: {
      drive: library,
      item: id,
      ...(sp && { site: String(site) }),
      location: digest(file.parentReference),
      word,
    },
  };
  return { item, tenant: digest([config['tenant_id'], config['user_id'], site, library]), stamp };
}
