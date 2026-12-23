/** HS-12: with four eyes, who started a run cannot approve it; the setting is opt-in. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { SESSION_COOKIE } from './auth/session.ts';
import { hashToken } from './auth/tokens.ts';
import { createTestApp, loginOwner } from './testing/app.ts';

let app: FastifyInstance;
let dataDir: string;
let owner: Record<string, string>;
let project: { id: string; column: string };

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'four-eyes-'));
  app = await createTestApp({ RUNLANE_DATA: dataDir });
  owner = await loginOwner(app);
  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    cookies: owner,
    payload: { slug: 'demo', name: 'Demo' },
  });
  project = { id: created.json().project.id, column: created.json().columns[0].id };
});
afterEach(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

function member(role: 'developer' | 'reviewer' | 'lead', name = role) {
  const user = app.ctx.repos.users.create({
    role: 'member',
    email: `${name}@example.org`,
    name,
    password_hash: 'unused',
    passkeys: [],
  });
  app.ctx.repos.access.members.create({ user_id: user.id, project_id: project.id, role });
  const token = `synthetic-${name}-session`;
  app.ctx.repos.sessions.create({
    user_id: user.id,
    token_hash: hashToken(token),
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  return { id: user.id, cookies: { [SESSION_COOKIE]: token } };
}

const ownerId = () => app.ctx.repos.users.list().find((u) => u.role === 'owner')!.id;

async function setFourEyes(enabled: boolean, cookies = owner) {
  return app.inject({
    method: 'PUT',
    url: `/api/projects/${project.id}/four-eyes`,
    cookies,
    payload: { enabled },
  });
}

/** A run started by `starterId` that waits for an approval of an external call. */
function pending(starterId: string) {
  const card = app.ctx.repos.cards.create({
    project_id: project.id,
    column_id: project.column,
    number: 1,
    title: 'Mail',
    body: '',
    kind: 'action',
  } as never);
  const run = app.ctx.repos.runs.create({
    card_id: card.id,
    attempt: 1,
    executor: 'fake',
    model: 'm',
    prompt: 'p',
    status: 'awaiting_approval',
  } as never);
  app.ctx.repos.cardEvents.create({
    card_id: card.id,
    type: 'run_queued',
    actor: `user:${starterId}`,
    payload: { run_id: run.id, attempt: 1 },
  });
  return app.ctx.repos.approvals.create({
    run_id: run.id,
    card_id: card.id,
    kind: 'tool_call',
    request: {
      title: 'send',
      tool: 'send',
      hash: 'h1',
      plugin_id: 'p',
      input: {},
      effect: 'external',
    },
    status: 'pending',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  } as never);
}

const decide = (id: string, cookies: Record<string, string>, decision = 'approved') =>
  app.inject({
    method: 'POST',
    url: `/api/approvals/${id}/decision`,
    cookies,
    payload: { decision, hash: 'h1' },
  });

const audit = (action: string) =>
  app.ctx.repos.auditLog.list().filter((entry) => entry.action === action);

describe('setting', () => {
  test('lead and owner may set it, a developer and a token may not, default is off', async () => {
    expect(app.ctx.repos.projects.get(project.id)!.defaults.four_eyes).toBeUndefined();
    const lead = member('lead');
    expect((await setFourEyes(true, lead.cookies)).statusCode).toBe(200);
    expect(app.ctx.repos.projects.get(project.id)!.defaults.four_eyes).toBe(true);
    const dev = member('developer');
    expect((await setFourEyes(false, dev.cookies)).statusCode).toBe(403);
    expect((await setFourEyes(false, owner)).statusCode).toBe(200);
    expect(app.ctx.repos.projects.get(project.id)!.defaults.four_eyes).toBeUndefined();
    expect(audit('project.four_eyes_updated')).toHaveLength(2);
    const tokenReply = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:write'], confirm_global_write: true },
    });
    const bearer = { authorization: `Bearer ${tokenReply.json().secret as string}` };
    const viaToken = await app.inject({
      method: 'PUT',
      url: `/api/projects/${project.id}/four-eyes`,
      headers: bearer,
      payload: { enabled: true },
    });
    expect(viaToken.statusCode).toBe(403);
  });

  test('the project patch cannot switch it', async () => {
    await setFourEyes(true);
    await app.inject({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      cookies: owner,
      payload: { defaults: { four_eyes: false } },
    });
    expect(app.ctx.repos.projects.get(project.id)!.defaults.four_eyes).toBe(true);
  });
});

describe('approvals', () => {
  test('off by default: the starter approves as before', async () => {
    const lead = member('lead');
    const approval = pending(lead.id);
    expect((await decide(approval.id, lead.cookies)).statusCode).toBe(200);
  });

  test('the starter cannot approve, but may reject; a second reviewer can approve', async () => {
    await setFourEyes(true);
    const lead = member('lead');
    const reviewer = member('reviewer');
    const approval = pending(lead.id);
    const refused = await decide(approval.id, lead.cookies);
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error?.code ?? refused.json().code).toBe('approvals.four_eyes_required');
    expect(app.ctx.repos.approvals.get(approval.id)!.status).toBe('pending');
    const view = await app.inject({ url: `/api/approvals/${approval.id}`, cookies: lead.cookies });
    expect(view.json().approval.four_eyes_blocked).toBe(true);
    const ok = await decide(approval.id, reviewer.cookies);
    expect(ok.statusCode).toBe(200);
    const entry = audit('approval.approved')[0]!;
    expect(entry.details).toMatchObject({
      started_by: [lead.id],
      decided_by: `user:${reviewer.id}`,
    });
    const second = pending(lead.id);
    expect((await decide(second.id, lead.cookies, 'rejected')).statusCode).toBe(200);
  });

  test('an owner who started it is bound while another reviewer exists', async () => {
    await setFourEyes(true);
    member('reviewer');
    const approval = pending(ownerId());
    const refused = await decide(approval.id, owner);
    expect(refused.statusCode).toBe(403);
    expect(audit('approval.self_approved_no_peer')).toHaveLength(0);
  });

  test('an owner who started it without any peer may approve, with an audit entry', async () => {
    await setFourEyes(true);
    member('developer');
    const approval = pending(ownerId());
    expect((await decide(approval.id, owner)).statusCode).toBe(200);
    expect(audit('approval.self_approved_no_peer')).toHaveLength(1);
  });

  test('another owner counts as a peer', async () => {
    await setFourEyes(true);
    app.ctx.repos.users.create({
      role: 'owner',
      email: 'second@example.org',
      name: 'second',
      password_hash: 'unused',
      passkeys: [],
    });
    expect((await decide(pending(ownerId()).id, owner)).statusCode).toBe(403);
  });

  test('a token never decides', async () => {
    await setFourEyes(true);
    const tokenReply = await app.inject({
      method: 'POST',
      url: '/api/api-tokens',
      cookies: owner,
      payload: { name: 't', scopes: ['api:write'], confirm_global_write: true },
    });
    const approval = pending(ownerId());
    const reply = await app.inject({
      method: 'POST',
      url: `/api/approvals/${approval.id}/decision`,
      headers: { authorization: `Bearer ${tokenReply.json().secret as string}` },
      payload: { decision: 'approved', hash: 'h1' },
    });
    expect(reply.statusCode).toBe(403);
    expect(app.ctx.repos.approvals.get(approval.id)!.status).toBe('pending');
  });
});

describe('merge path and chains', () => {
  test('the starter of the last run may not merge it, a peer may', async () => {
    const { assertFourEyes } = await import('./approvals/four-eyes.ts');
    await setFourEyes(true);
    const lead = member('lead');
    const reviewer = member('reviewer');
    const approval = pending(lead.id);
    const run = app.ctx.repos.runs.get(approval.run_id)!;
    const proj = app.ctx.repos.projects.get(project.id)!;
    expect(() => assertFourEyes(app.ctx, proj, run, `user:${lead.id}`)).toThrow(/Vieraugen/);
    expect(assertFourEyes(app.ctx, proj, run, `user:${reviewer.id}`).blocked).toBe(false);
    expect(assertFourEyes(app.ctx, proj, run, 'token:x').blocked).toBe(false);
  });

  test('a run that continues after an answer does not make the answerer a starter', async () => {
    const { startersOf } = await import('./approvals/four-eyes.ts');
    const lead = member('lead');
    const reviewer = member('reviewer');
    const first = pending(lead.id);
    const parent = app.ctx.repos.runs.update(first.run_id, {
      status: 'succeeded',
      exit_reason: 'decided',
    })!;
    const child = app.ctx.repos.runs.create({
      card_id: parent.card_id,
      attempt: 2,
      executor: 'fake',
      model: 'm',
      prompt: 'p',
      parent_run_id: parent.id,
    } as never);
    app.ctx.repos.cardEvents.create({
      card_id: parent.card_id,
      type: 'run_queued',
      actor: `user:${reviewer.id}`,
      payload: { run_id: child.id, attempt: 2 },
    });
    expect(startersOf(app.ctx, child)).toEqual([lead.id]);
  });
});
