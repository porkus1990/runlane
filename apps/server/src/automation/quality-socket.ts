/** Privileged adapters run behind private Unix sockets. No URLs, commands or
 * credentials are accepted from the PR, the ticket, an agent or an HTTP user. */
import { chmodSync, lstatSync } from 'node:fs';
import { createServer, request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { privateDir, trusted } from './release-io.ts';

const LIMIT = 16_384;
const invalid = () => new Error('Unavailable or invalid operator adapter');

function socket(dir: string, dataDir: string, name: string) {
  if (!privateDir(dir, dataDir) || !/^[a-zA-Z0-9._-]+[.]sock$/.test(name)) throw invalid();
  const path = join(dir, name);
  // Reject overlong names before the OS can truncate a path.
  if (Buffer.byteLength(path) > 103) throw invalid();
  return path;
}

async function body(stream: IncomingMessage) {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of stream) {
    size += part.length;
    if (size > LIMIT) throw invalid();
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
}

export function postAdapter(
  dir: string,
  dataDir: string,
  name: string,
  path: string,
  message: object,
  timeout = 4000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socketPath = socket(dir, dataDir, name);
    const info = lstatSync(socketPath);
    const data = Buffer.from(JSON.stringify(message));
    if (!info.isSocket() || !trusted(info) || data.length > LIMIT) throw invalid();
    const req = request(
      {
        socketPath,
        path,
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(timeout),
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(data.length) },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy();
          reject(invalid());
          return;
        }
        body(res).then(resolve, () => reject(invalid()));
      },
    );
    req.on('error', () => reject(invalid()));
    req.end(data);
  });
}

export async function listenAdapter(
  dir: string,
  dataDir: string,
  name: string,
  handle: (path: string, data: unknown) => Promise<unknown>,
) {
  const path = socket(dir, dataDir, name);
  const server = createServer({ requestTimeout: 6000, headersTimeout: 3000 }, async (req, res) => {
    try {
      if (req.method !== 'POST' || !req.url || req.headers['content-type'] !== 'application/json')
        throw invalid();
      const result = await handle(req.url, await body(req));
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(409, { Connection: 'close' });
      res.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      try {
        chmodSync(path, 0o600);
        resolve();
      } catch (e) {
        server.close();
        reject(e);
      }
    });
  });
  return () =>
    new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
}
