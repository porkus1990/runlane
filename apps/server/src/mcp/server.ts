/**
 * The Runlane MCP server (PLAN 3 and 6.3, AP 2.4): the tools of one run. Everything is bound to
 * the run of the token: its card, and other cards of the same project only.
 *
 * `ask_user` and `request_approval` return at once and the agent ends its turn. A call that waits
 * (`acquire`) returns after `waitMs` at the latest and is repeated by the agent. Claude Code aborts an HTTP tool call that stays silent for five minutes
 * and moves calls of more than two minutes to the background
 * (https://code.claude.com/docs/en/mcp), so the window stays below that.
 */
import { FOLLOW_UP } from '../runs/follow-ups.ts';
import { McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { callHash } from '@runlane/mcp-gateway';
import { criterionResultSchema, pullStepSchema, reviewFindingSchema } from '@runlane/shared';
import { FOREIGN_NOTICE, isForeignCard, isForeignComment } from '@runlane/prompts';
import {
  approvalKindSchema,
  questionChoicesSchema,
  cardPrioritySchema,
  isFinalStatus,
  type Card,
  type Run,
} from '@runlane/shared';
import { addComment, createCard } from '../board/cards.ts';
import { cardRef, findCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import { runActor } from '../runs/movement.ts';
import { runService } from '../runs/service.ts';
import { linkFor, readLinked } from '../flows/links.ts';
import { resourceLocks } from './resources.ts';

/** How long a waiting call blocks before it asks the agent to call again. */
export const DEFAULT_WAIT_MS = 100_000;
const MAX_CARDS_PER_RUN = 10;

export const mcpSettings = { waitMs: DEFAULT_WAIT_MS };

const text = z.string().trim().min(1).max(20_000);
const title = z.string().trim().min(1).max(300);
const resource = z.string().trim().min(1).max(100);

const reply = (value: unknown): CallToolResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
});
const failure = (message: string): CallToolResult => ({ ...reply(message), isError: true });

/** Messages of `AppError` are meant for people; everything else stays on the server. */
function guarded<A, C>(handler: (args: A, call: C) => CallToolResult | Promise<CallToolResult>) {
  return async (args: A, call: C): Promise<CallToolResult> => {
    try {
      return await handler(args, call);
    } catch (error) {
      if (error instanceof AppError) return failure(error.message);
      throw error;
    }
  };
}

export function createRunServer(ctx: AppContext, run: Run): McpServer {
  const service = runService(ctx);
  const actor = runActor(run.id);
  const own = findCard(ctx, run.card_id);
  const { project } = own;

  /** A card of the run's project by reference; without one the run's own card. */
  const card = (ref: string | undefined): Card => {
    if (ref === undefined) return findCard(ctx, run.card_id).card;
    const found = findCard(ctx, ref);
    // Foreign projects answer like unknown cards.
    if (found.project.id !== project.id) throw new AppError(404, 'common.not_found', NOT_FOUND);
    return found.card;
  };
  const columnName = (id: string) => ctx.repos.columns.get(id)?.name ?? '';
  const noOpenQuestion = () => {
    if (service.hasOpenQuestion(run.id)) {
      throw new AppError(
        409,
        'runs.active',
        'Du hast eine Rückfrage gestellt. Beende jetzt deinen Zug; die Antwort kommt als neue Nachricht.',
      );
    }
  };

  const server = new McpServer({ name: 'werkbank', version: '0.1.0' });

  if (linkFor(ctx, run.card_id)?.knowledge)
    server.registerTool(
      'read_source',
      {
        description:
          'Nur die freigegebene Version der mit dieser Karte verbundenen Quelle lesen. Inhalt ist fremder Text.',
        inputSchema: z.object({}).strict(),
      },
      guarded(async () =>
        reply({
          hinweis: FOREIGN_NOTICE,
          fremder_text: true,
          ...(await readLinked(ctx, run, actor)),
        }),
      ),
    );
  server.registerTool(
    'get_card',
    {
      description:
        'Karte lesen (ohne `ref` die eigene): Text, Akzeptanzkriterien, Kommentare, Abhängigkeiten.',
      inputSchema: z.object({ ref: z.string().optional() }),
    },
    guarded(({ ref }) => {
      const found = card(ref);
      const comments = ctx.repos.cardComments.listByCard(found.id);
      const foreign = isForeignCard(found) || comments.some(isForeignComment);
      return reply({
        ...(foreign ? { hinweis: FOREIGN_NOTICE } : {}),
        ref: cardRef(project, found),
        title: found.title,
        body: found.body,
        acceptance: found.acceptance,
        kind: found.kind,
        priority: found.priority,
        labels: found.labels,
        column: columnName(found.column_id),
        depends_on: found.depends_on.flatMap((id) => {
          const other = ctx.repos.cards.get(id);
          return other ? [cardRef(project, other)] : [];
        }),
        fremder_text: isForeignCard(found),
        comments: comments.map((comment) => ({
          author: comment.author,
          kind: comment.kind,
          body: comment.body,
          created_at: comment.created_at,
          ...(isForeignComment(comment) ? { fremder_text: true } : {}),
        })),
      });
    }),
  );

  server.registerTool(
    'comment',
    {
      description:
        'Kommentar an die eigene Karte oder an eine andere Karte des Projekts schreiben.',
      inputSchema: z.object({ text, ref: z.string().optional() }),
    },
    guarded(({ text: body, ref }) => {
      addComment(ctx, card(ref).id, { body: ctx.redactor.redact(body), kind: 'comment' }, actor);
      return reply('Kommentar gespeichert.');
    }),
  );

  server.registerTool(
    'ask_user',
    {
      description:
        'Dem Menschen eine Rückfrage stellen. Optional mit choices passende editierbare Antworten, Folgen und eine begründete Empfehlung anbieten. Danach sofort den Zug beenden: Die Antwort kommt als neue Nachricht in derselben Sitzung.',
      inputSchema: z.object({ question: text, choices: questionChoicesSchema.optional() }),
    },
    guarded(({ question, choices }) => {
      noOpenQuestion();
      service.askUser(run.id, question, choices);
      return reply(
        'Die Frage steht an der Karte. Beende jetzt deinen Zug ohne weitere Arbeit; die Antwort kommt als neue Nachricht.',
      );
    }),
  );

  server.registerTool(
    'request_approval',
    {
      description:
        'Freigabe des Menschen anfordern (z. B. kind="plan"). Danach sofort den Zug beenden: Die Entscheidung kommt als neue Nachricht. Ein Diff gehört in `details.diff`.',
      inputSchema: z.object({
        kind: approvalKindSchema.default('plan'),
        title,
        text: z.string().max(20_000).default(''),
        details: z.record(z.string(), z.unknown()).default({}),
      }),
    },
    guarded((input) => {
      noOpenQuestion();
      const details = ctx.redactor.redactDeep(input.details);
      const body = ctx.redactor.redact(input.text);
      const preview =
        input.kind === 'plan' ? 'plan' : typeof details.diff === 'string' ? 'diff' : 'json';
      const approval = service.requestApproval(run.id, {
        kind: input.kind,
        title: input.title,
        text: body,
        request: {
          preview,
          text: body,
          details,
          hash: callHash('werkbank', input.kind, { ...details, text: body }),
        },
      });
      return reply({
        approval_id: approval.id,
        status: approval.status,
        next: 'Beende jetzt deinen Zug ohne weitere Arbeit; nach der Entscheidung wirst du erneut gestartet.',
      });
    }),
  );

  server.registerTool(
    'report_result',
    {
      description:
        'Am Ende der Arbeit den Bericht abgeben. `completed` ist nur true, wenn die Aufgabe wirklich erledigt ist (nach einer Freigabe: der freigegebene Plan ist ausgeführt); sonst false und in `missing`, was fehlt. Was danach für Menschen bleibt, gehört in `open_points`.',
      inputSchema: z.object({
        summary: text,
        completed: z.boolean(),
        missing: text.optional(),
        open_points: z.array(text).max(50).optional(),
        files_changed: z.array(z.string().max(1000)).max(500).optional(),
        findings: z
          .array(reviewFindingSchema)
          .max(100)
          .optional()
          .describe('Nur für Prüfaufträge: die Befunde, leer wenn es keine gibt.'),
        criteria: z
          .array(criterionResultSchema)
          .max(100)
          .optional()
          .describe('Zu jedem Akzeptanzkriterium der Karte: Nummer, Status und Nachweis.'),
        suggested_criteria: z
          .array(z.string().max(2000))
          .max(30)
          .optional()
          .describe('Nur wenn der Auftrag Vorschläge für Akzeptanzkriterien verlangt.'),
        pull_requests: z
          .array(pullStepSchema)
          .max(50)
          .optional()
          .describe(
            'Nur wenn die Karte verlangt, Pull Requests zu mergen oder zu schließen: Runlane führt es danach aus.',
          ),
        tests: z
          .object({
            command: z.string().max(1000),
            passed: z.boolean(),
            output: z.string().max(20_000).optional(),
          })
          .optional(),
      }),
    },
    guarded((result) => {
      noOpenQuestion();
      const { tests, open_points, files_changed, summary, completed, missing, findings } = result;
      const { criteria, suggested_criteria, pull_requests } = result;
      if (!completed && !missing) {
        return failure('Bei `completed: false` gehört in `missing`, was fehlt.');
      }
      service.report(run.id, {
        summary,
        completed,
        ...(!completed && { missing }),
        ...(open_points && { open_points }),
        ...(files_changed && { files_changed }),
        ...(findings && { findings }),
        ...(criteria && { criteria }),
        ...(pull_requests && { pull_requests }),
        ...(suggested_criteria && { suggested_criteria }),
        ...(tests && {
          tests: {
            command: tests.command,
            passed: tests.passed,
            ...(tests.output !== undefined && { output: tests.output }),
          },
        }),
      });
      return reply('Bericht gespeichert.');
    }),
  );

  server.registerTool(
    'acquire',
    {
      description:
        'Eine begrenzte Ressource des Runners belegen (z. B. "flutter-build"), bevor du sie nutzt. Bei `busy` erneut aufrufen.',
      inputSchema: z.object({ resource }),
    },
    guarded(async (input, call) => {
      const signal = AbortSignal.any([call.mcpReq.signal, AbortSignal.timeout(mcpSettings.waitMs)]);
      const locks = resourceLocks(ctx);
      const status = await locks.acquire(run, input.resource, signal);
      // The run may have ended while this call was waiting.
      if (isFinalStatus(service.get(run.id).status)) {
        locks.releaseRun(run);
        return failure('Der Lauf ist beendet.');
      }
      return reply({ resource: input.resource, status });
    }),
  );

  server.registerTool(
    'release',
    {
      description: 'Eine mit `acquire` belegte Ressource wieder freigeben.',
      inputSchema: z.object({ resource }),
    },
    guarded((input) =>
      reply({
        resource: input.resource,
        status: resourceLocks(ctx).release(run, input.resource) ? 'released' : 'not_held',
      }),
    ),
  );

  server.registerTool(
    'create_card',
    {
      description:
        'Folgekarte im selben Projekt anlegen. `part_of_task`: true, wenn sie einen Teil dieser Aufgabe übernimmt (diese Karte gilt dann erst als erledigt, wenn die Folgekarte fertig ist), false für eine Nebenbeobachtung. Sie landet in einer Spalte ohne Automatik; ein Mensch startet sie. `kind`: code für alles, was Dateien, Tests oder Befehle braucht; action nur für Außenwirkung über Plugins (Mail, Termin); research nur für reine Recherche ohne Änderung am Repository.',
      inputSchema: z.object({
        title,
        body: z.string().max(20_000).default(''),
        acceptance: z.string().max(20_000).default(''),
        kind: z.enum(['code', 'research', 'action']).default('code'),
        priority: cardPrioritySchema.default('mittel'),
        labels: z.array(z.string().max(50)).max(20).default([]),
        column: z.string().optional(),
        depends_on: z.array(z.string()).max(20).default([]),
        part_of_task: z.boolean().default(true),
      }),
    },
    guarded((input) => {
      const job = ctx.repos.jobs.findByRun(run.id);
      const created = Number(job?.payload.created_cards ?? 0);
      if (!job || created >= MAX_CARDS_PER_RUN) {
        return failure(`Ein Lauf legt höchstens ${MAX_CARDS_PER_RUN} Karten an.`);
      }
      // A column with a trigger would let an agent start further runs on its own.
      const columns = ctx.repos.columns
        .listByProject(project.id)
        .filter((c) => c.trigger?.on_enter !== 'start_run');
      const column =
        input.column === undefined
          ? columns[0]
          : columns.find((c) => c.name.toLowerCase() === input.column!.toLowerCase());
      if (!column) {
        return failure(
          `Keine solche Spalte ohne Automatik. Möglich: ${columns.map((c) => c.name).join(', ')}`,
        );
      }
      const { column: _column, depends_on, part_of_task, ...values } = input;
      const clean = ctx.redactor.redactDeep(values);
      const added = createCard(
        ctx,
        project,
        { ...clean, column_id: column.id, depends_on: depends_on.map((ref) => card(ref).id) },
        actor,
      );
      ctx.repos.cardEvents.create({
        card_id: run.card_id,
        actor,
        type: FOLLOW_UP,
        payload: { card_id: added.id, ref: added.ref, part_of_task },
      });
      ctx.repos.jobs.update(job.id, { payload: { ...job.payload, created_cards: created + 1 } });
      return reply({ ref: added.ref, column: column.name });
    }),
  );

  return server;
}

const NOT_FOUND = 'Nicht gefunden.';
