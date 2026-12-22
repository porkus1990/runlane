import { createHash } from 'node:crypto';
import { createRepositories, newId } from '@werkbank/db';
import {
  costPreviewInputSchema,
  idSchema,
  microsSchema,
  priceVersionInputSchema,
} from '@werkbank/shared';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { actorOf } from '../auth/guard.ts';
import { findProject } from '../board/common.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { costBalance, recordCost, storePrice } from '../runs/costs.ts';
import { runnerHub } from '../runners/hub.ts';
import { runService } from '../runs/service.ts';

type Id = { Params: { id: string } };
const owner = { config: { ownerOnly: true } };
const page = z.strictObject({
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const reconciliation = z.strictObject({
  correction: z.boolean().default(false),
  operation_id: idSchema,
  expected_charged_micros: microsSchema,
  total_micros: microsSchema,
  receipt_ref: z.string().regex(/^[A-Za-z0-9._:/-]{1,120}$/),
});

const costs: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  app.get('/api/automation/prices', owner, async () => ({
    operation_id: newId(),
    prices: ctx.repos.costs.prices(),
  }));
  app.post('/api/automation/prices', owner, async (request, reply) => {
    const input = parse(priceVersionInputSchema, request.body);
    const price = ctx.db.transaction(
      (tx) => {
        const repos = createRepositories(tx);
        const existing = repos.costs.price(input.operation_id);
        const price = storePrice(repos, input);
        if (!existing)
          repos.auditLog.create({
            actor: actorOf(request),
            action: 'costs.price_added',
            target: price.id,
            details: {},
          });
        return price;
      },
      { behavior: 'immediate' },
    );
    return reply.status(201).send({ price });
  });

  app.post<Id>('/api/projects/:id/cost-previews', async (request) => {
    const project = findProject(ctx, request.params.id);
    const input = parse(costPreviewInputSchema, request.body);
    const card = ctx.repos.cards.get(input.card_id);
    if (!card || card.project_id !== project.id) throw notFound();
    const preview = runService(ctx).preview(card, input);
    return request.auth?.kind === 'session' && request.auth.user.role === 'owner'
      ? preview
      : { ...preview, available_micros: null };
  });

  app.get<Id>('/api/projects/:id/costs', owner, async (request) => {
    const project = findProject(ctx, request.params.id);
    const { after, limit } = parse(page, request.query);
    const rows = ctx.repos.costs.listHolds(project.id, after, limit + 1);
    return {
      ...costBalance(ctx.repos, new Date(), project),
      holds: rows.slice(0, limit).map((row) => ({ ...row, operation_id: newId() })),
      next: rows.length > limit ? rows[limit - 1]!.hold.id : null,
    };
  });

  app.post<{ Params: { id: string; attempt: string } }>(
    '/api/projects/:id/costs/:attempt/reconcile',
    owner,
    async (request) => {
      const projectId = findProject(ctx, request.params.id).id;
      const attemptId = parse(idSchema, request.params.attempt);
      const input = parse(reconciliation, request.body);
      const actor = actorOf(request);
      const hold = ctx.db.transaction(
        (tx) => {
          const repos = createRepositories(tx);
          const reserved = repos.costs.hold(attemptId);
          if (!reserved || reserved.project_id !== projectId) throw notFound();
          const previous = repos.auditLog.get(input.operation_id);
          const action = input.correction ? 'costs.adjusted' : 'costs.reconciled';
          const receiptId = 'owner:' + createHash('sha256').update(input.receipt_ref).digest('hex');
          const stale = () =>
            new AppError(409, 'costs.stale', 'Der Abrechnungsstand hat sich geändert.');
          const details = {
            expected_charged_micros: input.expected_charged_micros,
            total_micros: input.total_micros,
            receipt_ref: ctx.redactor.redact(input.receipt_ref),
            receipt_id: receiptId,
          };
          if (previous) {
            if (
              previous.action !== action ||
              previous.target !== reserved.id ||
              JSON.stringify(previous.details) !== JSON.stringify(details)
            )
              throw stale();
            return reserved;
          }
          if (
            (input.correction
              ? reserved.state !== 'final' || input.total_micros <= reserved.charged_micros
              : reserved.state !== 'uncertain') ||
            repos.costs.receipt(reserved, receiptId) ||
            reserved.charged_micros !== input.expected_charged_micros ||
            input.total_micros < reserved.charged_micros
          )
            throw stale();
          const result = recordCost(
            repos,
            reserved,
            receiptId,
            'final',
            input.total_micros,
            new Date(),
            input.correction ? 'owner-confirmed' : undefined,
          );
          repos.auditLog.create({
            id: input.operation_id,
            actor,
            action,
            target: reserved.id,
            details: { ...details },
          });
          if (result.incident)
            repos.auditLog.create({
              actor,
              action: 'costs.incident',
              target: reserved.id,
              details: { reason: 'overrun' },
            });
          return repos.costs.hold(attemptId)!;
        },
        { behavior: 'immediate' },
      );
      runnerHub(ctx).wake();
      return { hold };
    },
  );
};

export default costs;
