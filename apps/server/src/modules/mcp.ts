/**
 * `/api/mcp`: the Werkbank MCP server over streamable HTTP (AP 2.4), and `/api/mcp/plugins`: the
 * plugin gateway of the run (AP 6.7a). Neither uses the login of the API: the only credential is
 * the run token of `mcp/access.ts`, and it is worth nothing elsewhere.
 */
import { reserveExternal } from '../runs/external.ts';
import { Readable } from 'node:stream';
import { createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { Gateway } from '@werkbank/mcp-gateway';
import type { Run } from '@werkbank/shared';
import { createApprovalService } from '../approvals/service.ts';
import { errorBody } from '../errors.ts';
import { runOfToken } from '../mcp/access.ts';
import { createRunServer } from '../mcp/server.ts';
import { pluginHost } from '../plugins/host.ts';
import { MCP_PATH, PLUGINS_PATH, runService } from '../runs/service.ts';

const mcp: FastifyPluginAsync = async (app) => {
  const { ctx } = app;
  const open = new Set<AbortController>();
  const host = pluginHost(ctx);
  const runs = runService(ctx);
  const approvals = createApprovalService(ctx);
  const onerror = (error: Error) => app.log.warn(`MCP: ${ctx.redactor.redact(error.message)}`);
  const gateways = new Map<string, Gateway>();
  const werkbank = createMcpHandler(
    ({ authInfo }) => createRunServer(ctx, ctx.repos.runs.get(authInfo!.clientId)!),
    { onerror },
  );
  const plugins = createMcpHandler(({ authInfo }) => gateways.get(authInfo!.clientId)!.server(), {
    onerror,
  });
  app.addHook('preClose', async () => {
    for (const abort of open) abort.abort();
    await werkbank.close();
    await plugins.close();
    await host.closeAll();
  });

  async function serve(
    handler: ReturnType<typeof createMcpHandler>,
    run: Run,
    token: string,
    request: FastifyRequest,
    reply: FastifyReply,
  ) {
    const abort = new AbortController();
    open.add(abort);
    reply.raw.once('close', () => {
      open.delete(abort);
      abort.abort();
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      for (const item of [value ?? []].flat()) headers.append(name, item);
    }
    const response = await handler.fetch(
      new Request(new URL(request.url, 'http://localhost'), {
        method: request.method,
        headers,
        signal: abort.signal,
      }),
      {
        authInfo: { token, clientId: run.id, scopes: [] },
        ...(request.body === undefined ? {} : { parsedBody: request.body }),
      },
    );
    reply.status(response.status);
    response.headers.forEach((value, name) => void reply.header(name, value));
    return reply.send(response.body ? Readable.fromWeb(response.body) : null);
  }

  /** The gateway asks the approval service directly, always with the current state of the run. */
  const gatewayFor = (run: Run) =>
    host.open(run, () => runs.pluginConfig(run), {
      reserveExternal: (tool, fingerprint) => reserveExternal(ctx, run.id, tool, fingerprint),
      approvals: {
        request: async (call) => approvals.gate(runs.get(run.id), call),
        take: async (approvalId) => approvals.take(runs.get(run.id), approvalId),
      },
      redact: ctx.redactor.redact,
      warn: (message) => app.log.warn(`Plugin-Gateway: ${ctx.redactor.redact(message)}`),
    });

  for (const url of [MCP_PATH, PLUGINS_PATH]) {
    app.route({
      method: ['GET', 'POST', 'DELETE'],
      url,
      config: { public: true },
      handler: async (request, reply) => {
        const header = request.headers.authorization;
        const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
        const run = runOfToken(ctx, token);
        if (!run) {
          return reply.status(401).send(errorBody('auth.required', 'Bitte anmelden.'));
        }
        if (url === MCP_PATH) return serve(werkbank, run, token, request, reply);
        const gateway = gatewayFor(run);
        if (!gateway)
          return reply.status(404).send(errorBody('common.not_found', 'Nicht gefunden.'));
        gateways.set(run.id, await gateway);
        return serve(plugins, run, token, request, reply);
      },
    });
  }
};

export default mcp;
