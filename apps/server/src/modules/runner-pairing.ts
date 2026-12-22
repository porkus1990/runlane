import { randomBytes } from 'node:crypto';
import { createRepositories } from '@werkbank/db';
import { RUNNER_VERSION } from '@werkbank/runner-core/version';
import { RUNNER_PROTOCOL_VERSION, idSchema } from '@werkbank/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { hashToken, randomToken, safeEqual } from '../auth/tokens.ts';
import { AppError, notFound, parse } from '../errors.ts';

const PREFIX = '/api/runners/pairing';
const CODE_LIFETIME = 5 * 60_000;
const TOKEN_LIFETIME = 30 * 24 * 60 * 60_000;
const CODE_CHARACTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const deviceSecret = z.string().regex(/^wbd_[\w-]{43}$/);
const runnerSecret = z.string().regex(/^wbp_[\w-]{43}$/);
const deviceInput = z.object({ device_secret: deviceSecret });
const confirmInput = deviceInput.extend({ token: runnerSecret });
const startInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\p{C}]+$/u),
  version: z.string().min(1).max(50),
  protocol_version: z.number().int(),
});
const codeInput = z.object({
  code: z
    .string()
    .trim()
    .max(12)
    .transform((value) => value.toUpperCase().replace(/[- ]/g, ''))
    .pipe(z.string().regex(/^[2-9A-HJ-NP-Z]{8}$/)),
});
const approveInput = codeInput.extend({ project_id: idSchema });
const ownerOptions = {
  config: { ownerOnly: true, rateLimit: { max: 20, timeWindow: '1 minute' } },
};
const deviceOptions = { config: { public: true, rateLimit: { max: 60, timeWindow: '1 minute' } } };

function gone() {
  return new AppError(
    410,
    'runners.pairing_expired',
    'Der Kopplungscode ist abgelaufen oder ungültig.',
  );
}

function code() {
  return [...randomBytes(8)].map((byte) => CODE_CHARACTERS[byte & 31]).join('');
}

const pairing: FastifyPluginAsync = async (app) => {
  const { config, db, repos, live } = app.ctx;
  if (!config.runnerPairing) return;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const loopback =
      /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(request.ip) &&
      /^(localhost|127\.0\.0\.1|\[::1\]|::1)$/.test(request.hostname);
    if (request.protocol !== 'https' && !loopback) {
      throw new AppError(403, 'runners.pairing_https', 'Kopplung benötigt HTTPS oder localhost.');
    }
  });

  app.post(
    `${PREFIX}/start`,
    {
      config: { public: true, rateLimit: { max: 6, timeWindow: '5 minutes' } },
      bodyLimit: 1024,
    },
    async (request, reply) => {
      const { name, version, protocol_version } = parse(startInput, request.body);
      if (version !== RUNNER_VERSION || protocol_version !== RUNNER_PROTOCOL_VERSION) {
        throw new AppError(
          409,
          'runners.pairing_version',
          'Runner und Server müssen dieselbe Runner-Version verwenden. Lade das aktuelle Paket herunter.',
        );
      }
      const now = Date.now();
      const expires_at = new Date(now + CODE_LIFETIME).toISOString();
      const device_secret = randomToken('wbd_');
      const created = db.transaction(
        (tx) => {
          const { runnerPairings } = createRepositories(tx);
          runnerPairings.deleteExpired(new Date(now).toISOString());
          for (let attempt = 0; attempt < 4; attempt++) {
            const value = code();
            if (
              runnerPairings.create({
                device_hash: hashToken(device_secret),
                code_hash: hashToken(value),
                name,
                version,
                expires_at,
              })
            )
              return `${value.slice(0, 4)}-${value.slice(4)}`;
          }
          return null;
        },
        { behavior: 'immediate' },
      );
      if (!created)
        throw new AppError(
          503,
          'runners.pairing_unavailable',
          'Kopplung ist kurzzeitig nicht verfügbar.',
        );
      return reply.status(201).send({ code: created, device_secret, expires_at });
    },
  );

  app.post(`${PREFIX}/inspect`, { ...ownerOptions, bodyLimit: 1024 }, async (request) => {
    const { code } = parse(codeInput, request.body);
    const row = repos.runnerPairings.byCode(hashToken(code));
    if (!row || row.expires_at <= new Date().toISOString()) throw gone();
    const { name, version, expires_at } = row;
    return { name, version, expires_at };
  });

  app.post(`${PREFIX}/approve`, { ...ownerOptions, bodyLimit: 1024 }, async (request, reply) => {
    const { code, project_id } = parse(approveInput, request.body);
    if (request.auth?.kind !== 'session') throw gone();
    const user = request.auth.user.id;
    db.transaction(
      (tx) => {
        const { runnerPairings, projects, auditLog } = createRepositories(tx);
        const row = runnerPairings.byCode(hashToken(code));
        if (!row || row.expires_at <= new Date().toISOString()) throw gone();
        if (row.approved_by)
          throw new AppError(409, 'runners.pairing_approved', 'Gerät wurde bereits bestätigt.');
        if (!projects.get(project_id)) throw notFound();
        runnerPairings.update(row.device_hash, { project_id, approved_by: user });
        auditLog.create({
          actor: actorOf(request),
          action: 'runner.pairing_approved',
          target: project_id,
        });
      },
      { behavior: 'immediate' },
    );
    return reply.status(204).send();
  });

  app.post(`${PREFIX}/reject`, { ...ownerOptions, bodyLimit: 1024 }, async (request, reply) => {
    const { code } = parse(codeInput, request.body);
    db.transaction(
      (tx) => {
        const { runnerPairings } = createRepositories(tx);
        const row = runnerPairings.byCode(hashToken(code));
        if (!row || row.expires_at <= new Date().toISOString()) throw gone();
        runnerPairings.delete(row.device_hash);
      },
      { behavior: 'immediate' },
    );
    return reply.status(204).send();
  });

  app.post(`${PREFIX}/poll`, { ...deviceOptions, bodyLimit: 1024 }, async (request, reply) => {
    const { device_secret } = parse(deviceInput, request.body);
    const key = hashToken(device_secret);
    const token = db.transaction(
      (tx) => {
        const { runnerPairings } = createRepositories(tx);
        const row = runnerPairings.get(key);
        if (!row || row.expires_at <= new Date().toISOString() || row.credential_hash) throw gone();
        if (!row.project_id || !row.approved_by) return null;
        const value = randomToken('wbp_');
        // Only a hash is retained. The credential cannot authorize requests before confirmation.
        runnerPairings.update(key, { credential_hash: hashToken(value), code_hash: null });
        return value;
      },
      { behavior: 'immediate' },
    );
    return token ? reply.send({ token }) : reply.status(202).send();
  });

  app.post(`${PREFIX}/confirm`, { ...deviceOptions, bodyLimit: 1024 }, async (request) => {
    const { device_secret, token } = parse(confirmInput, request.body);
    const key = hashToken(device_secret);
    const now = Date.now();
    return db.transaction(
      (tx) => {
        const { runnerPairings, apiTokens, users, access, auditLog } = createRepositories(tx);
        const row = runnerPairings.get(key);
        if (
          !row?.project_id ||
          !row.approved_by ||
          !row.credential_hash ||
          row.expires_at <= new Date(now).toISOString() ||
          !safeEqual(row.credential_hash, hashToken(token))
        )
          throw gone();
        if (row.token_id) {
          const existing = apiTokens.get(row.token_id);
          if (!existing) throw gone();
          return { expires_at: existing.expires_at };
        }
        if (
          users.get(row.approved_by)?.role !== 'owner' ||
          access.identity(row.approved_by)?.disabled
        ) {
          throw gone();
        }
        const expires_at = new Date(now + TOKEN_LIFETIME).toISOString();
        const accessToken = apiTokens.create({
          name: row.name,
          project_id: row.project_id,
          hash: row.credential_hash,
          scopes: ['runner'],
          expires_at,
        });
        runnerPairings.update(key, { token_id: accessToken.id });
        auditLog.create({
          actor: `user:${row.approved_by}`,
          action: 'runner.paired',
          target: accessToken.id,
        });
        return { expires_at };
      },
      { behavior: 'immediate' },
    );
  });

  app.post(`${PREFIX}/cancel`, { ...deviceOptions, bodyLimit: 1024 }, async (request, reply) => {
    const { device_secret } = parse(deviceInput, request.body);
    const key = hashToken(device_secret);
    const revoked = db.transaction(
      (tx) => {
        const { runnerPairings, apiTokens, auditLog } = createRepositories(tx);
        const row = runnerPairings.get(key);
        if (!row || row.expires_at <= new Date().toISOString()) return null;
        runnerPairings.delete(key);
        if (!row.token_id) return null;
        apiTokens.delete(row.token_id);
        auditLog.create({
          actor: `token:${row.token_id}`,
          action: 'api_token.deleted',
          target: row.token_id,
        });
        return row.token_id;
      },
      { behavior: 'immediate' },
    );
    if (revoked) live.revoke('token', revoked);
    return reply.status(204).send();
  });
};

export default pairing;
