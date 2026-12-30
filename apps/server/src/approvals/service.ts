/**
 * Approvals (PLAN 7.4, AP 3.1): the gate the plugin gateway asks, and the decisions of the human.
 * An approval of a tool call is bound to the hash of exactly that call and can be used once.
 */
import { z } from 'zod';
import { callHash, hardLock, type ApprovedCall } from '@runlane/mcp-gateway';
import {
  isFinalStatus,
  toolEffectSchema,
  type Actor,
  type Approval,
  type JsonRecord,
  type Run,
} from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { acceptCard } from '../automation/handling.ts';
import { AppError, notFound } from '../errors.ts';
import { assertRunKnowledgeCurrent } from '../planning/context.ts';
import { runService } from '../runs/service.ts';
import { atomically } from '../runs/transitions.ts';
import { assertFourEyes } from './four-eyes.ts';
import { announce, approvalsOfChain, planApproved } from './store.ts';

export const gateRequestSchema = z.object({
  plugin_id: z.string().max(100),
  tool: z.string().max(200),
  effect: toolEffectSchema,
  preview: z.string().max(50).nullable().default(null),
  input: z.record(z.string(), z.unknown()),
  binding: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type GateRequest = z.infer<typeof gateRequestSchema>;

export const decisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  /** Hash of the request the human saw. */
  hash: z.string(),
  note: z.string().trim().max(5000).nullable().default(null),
  /** "Ändern": the call (or the plan, as `{ text }`) as the human wants it. */
  input: z.record(z.string(), z.unknown()).optional(),
  /** Language of the person deciding: names the columns of a project that gets created. */
  locale: z.enum(['de', 'en']).optional(),
});
export type Decision = z.infer<typeof decisionSchema>;

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export function createApprovalService(ctx: AppContext) {
  const runs = runService(ctx);
  const { approvals } = ctx.repos;

  const get = (id: string): Approval => {
    const approval = approvals.get(id);
    if (!approval) throw notFound();
    return approval;
  };

  const answer = (approval: Approval): ApprovedCall => ({
    decision: approval.status,
    approval_id: approval.id,
    note: approval.note,
  });

  /** Hands out an approved call once. */
  function use(approval: Approval): ApprovedCall {
    const request = approval.request;
    approvals.update(approval.id, { request: { ...request, used_at: new Date().toISOString() } });
    return {
      ...answer(approval),
      plugin_id: str(request.plugin_id),
      tool: str(request.tool),
      input: request.input as JsonRecord,
      hash: str(request.hash),
    };
  }

  const usable = (a: Approval) => a.status === 'approved' && !a.request.used_at;

  return {
    get,

    /** The gateway asks before it runs a call that needs an approval. */
    gate(run: Run, call: GateRequest): ApprovedCall {
      assertRunKnowledgeCurrent(ctx, run.id);
      const locked = hardLock(call.tool, call.effect, call.input);
      if (locked) return { decision: 'rejected', note: locked };
      const hash = callHash(call.plugin_id, call.tool, call.input, call.binding);
      const same = approvalsOfChain(ctx, run).filter((a) => a.request.hash === hash);
      const granted = same.find(usable);
      if (granted) return use(granted);
      const pending = same.find((a) => a.status === 'pending');
      if (pending) return answer(pending);
      const rejected = same.find((a) => a.status === 'rejected');
      if (rejected) return answer(rejected);

      const level = runs.levelOf(run);
      if (level === 'plan') {
        if (!planApproved(ctx, run)) {
          return {
            decision: 'rejected',
            note: 'Erst den Plan freigeben lassen (request_approval mit kind="plan").',
          };
        }
        if (call.effect !== 'external') {
          return { decision: 'approved', input: call.input, hash };
        }
      }
      if (JSON.stringify(ctx.redactor.redactDeep(call.input)) !== JSON.stringify(call.input)) {
        return {
          decision: 'rejected',
          note: 'Der Aufruf enthält ein Geheimnis und kann nicht zur Freigabe angezeigt werden.',
        };
      }
      const approval = runs.requestApproval(run.id, {
        kind: call.preview === 'email' && call.effect === 'external' ? 'send' : 'tool_call',
        title: call.tool,
        text: '',
        request: {
          plugin_id: call.plugin_id,
          tool: call.tool,
          effect: call.effect,
          preview: call.preview ?? 'json',
          input: call.input,
          ...(call.binding ? { binding: call.binding } : {}),
          hash,
        },
      });
      if (approval.request.hash !== hash) {
        return {
          decision: 'rejected',
          note: 'Es wartet schon eine andere Freigabe. Beende deinen Zug.',
        };
      }
      return answer(approval);
    },

    /** `freigabe_ausfuehren`: the approved call, once. */
    take(run: Run, approvalId: string): ApprovedCall {
      assertRunKnowledgeCurrent(ctx, run.id);
      const found = approvalsOfChain(ctx, run).find((a) => a.id === approvalId);
      if (!found || !found.request.tool) {
        return { decision: 'rejected', note: 'Diese Freigabe gibt es für diesen Lauf nicht.' };
      }
      if (found.status !== 'approved') return { ...answer(found), decision: found.status };
      if (!usable(found)) {
        return { decision: 'rejected', note: 'Diese Freigabe wurde schon verwendet.' };
      }
      return use(found);
    },

    decide(id: string, decision: Decision, actor: Actor): Approval {
      const approval = get(id);
      this.expire();
      const current = get(id);
      if (current.status !== 'pending') {
        throw new AppError(
          409,
          current.status === 'expired' ? 'approvals.expired' : 'approvals.decided',
          current.status === 'expired'
            ? 'Die Freigabe ist abgelaufen.'
            : 'Über diese Freigabe wurde schon entschieden.',
        );
      }
      if (decision.hash !== approval.request.hash) {
        throw new AppError(409, 'approvals.changed', 'Die Anfrage passt nicht zur Anzeige.');
      }
      if (isFinalStatus(runs.get(approval.run_id).status)) {
        throw new AppError(409, 'runs.not_active', 'Der Lauf ist schon beendet.');
      }

      const card = ctx.repos.cards.get(approval.card_id)!;
      if (card.archived || ctx.repos.projects.get(card.project_id)!.archived) {
        throw new AppError(409, 'board.card_archived', 'Die Karte ist archiviert.');
      }

      if (decision.decision === 'approved') assertRunKnowledgeCurrent(ctx, approval.run_id, card);
      const project = ctx.repos.projects.get(card.project_id)!;
      if (
        decision.decision === 'approved' &&
        project.defaults.independent_approval &&
        approval.kind !== 'plan' &&
        (approval.kind !== 'tool_call' || approval.request.effect !== 'read')
      ) {
        // A continuation after a question or approval must not erase the initiator.
        const events = ctx.repos.cardEvents.listByCard(card.id);
        let source = ctx.repos.runs.get(approval.run_id);
        const visited = new Set<string>();
        while (source && !visited.has(source.id)) {
          const id = source.id;
          visited.add(id);
          const origin = events.find((e) => e.type === 'run_queued' && e.payload.run_id === id);
          if (origin?.actor === actor)
            throw new AppError(
              403,
              'approvals.independent',
              'Eine andere Person muss diese Aktion freigeben.',
            );
          source = source.parent_run_id ? ctx.repos.runs.get(source.parent_run_id) : undefined;
        }
      }
      // HS-12: with four eyes, the person who started the run may reject but not approve.
      const four =
        decision.decision === 'approved'
          ? assertFourEyes(
              ctx,
              ctx.repos.projects.get(card.project_id)!,
              runs.get(approval.run_id),
              actor,
            )
          : undefined;

      let request = approval.request;
      if (decision.decision === 'approved' && decision.input) {
        const input = ctx.redactor.redactDeep(decision.input);
        const tool = str(request.tool);
        if (tool) {
          const locked = hardLock(tool, request.effect as GateRequest['effect'], input);
          if (locked) throw new AppError(409, 'approvals.locked', locked);
          request = {
            ...request,
            input,
            original_input: request.input,
            hash: callHash(str(request.plugin_id), tool, input, str(request.binding)),
          };
        } else {
          const text = str(input.text);
          request = {
            ...request,
            text,
            original_text: request.text,
            // The human's words replace a placeholder of the server.
            text_code: undefined,
            hash: callHash('werkbank', approval.kind, { ...input, text }),
          };
        }
      }
      const changed = request !== approval.request;
      if (approval.kind === 'create_repo' && decision.locale) {
        request = { ...request, locale: decision.locale };
      }
      // Decision, end of the run and its follow-up are one step: a refused follow-up leaves
      // the approval open (P4-1).
      return atomically(ctx, () => {
        acceptCard(ctx, card, actor);
        const decided = approvals.update(id, {
          status: decision.decision,
          request,
          note: decision.note ? ctx.redactor.redact(decision.note) : null,
          decided_by: actor,
          decided_at: new Date().toISOString(),
        })!;
        ctx.repos.auditLog.create({
          actor,
          action: `approval.${decision.decision}`,
          target: id,
          details: {
            run_id: approval.run_id,
            title: str(request.title) || str(request.tool),
            hash: str(request.hash),
            changed,
            started_by: four?.starters ?? [],
            decided_by: actor,
          },
        });
        if (four?.selfApproved) {
          ctx.repos.auditLog.create({
            actor,
            action: 'approval.self_approved_no_peer',
            target: id,
            details: { run_id: approval.run_id, started_by: four.starters },
          });
        }
        announce(ctx, 'decided', decided);
        runs.decided(decided, actor);
        return decided;
      });
    },

    /** Continues a run that was paused because its approval expired. */
    resume(id: string, actor: Actor): Run {
      const approval = get(id);
      if (approval.status !== 'expired') {
        throw new AppError(409, 'approvals.not_expired', 'Die Freigabe ist nicht abgelaufen.');
      }
      const card = ctx.repos.cards.get(approval.card_id)!;
      return atomically(ctx, () => {
        acceptCard(ctx, card, actor);
        return runs.resume(approval, actor);
      });
    },

    /** Marks overdue requests; their runs stay paused until someone continues them. */
    expire(now = Date.now()): void {
      for (const approval of approvals.listPending()) {
        if (!approval.expires_at || Date.parse(approval.expires_at) >= now) continue;
        const expired = approvals.update(approval.id, { status: 'expired' })!;
        announce(ctx, 'expired', expired);
        runs.expired(expired);
      }
    },
  };
}
