/**
 * "New project" (PLAN 6.7, 10.2): what is approved, creating the repository and the project, and
 * filling the board once the skeleton is there. The run service drives it.
 */
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { createRepositories, sortKeyBetween } from '@runlane/db';
import { callHash } from '@runlane/mcp-gateway';
import {
  LEGACY_NEW_PROJECT_KEY,
  NEW_PROJECT_KEY,
  type NewProjectMarker,
} from '@runlane/runner-core';
import {
  defaultColumns,
  type Actor,
  type Approval,
  type Card,
  type JsonRecord,
  type Project,
} from '@runlane/shared';
import type { PromptInput } from '@runlane/prompts';
import { createCard } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import type { AppContext } from '../context.ts';
import { gitService } from '../git/service.ts';
import type { ApprovalInput } from '../runs/service.ts';
import { newProjectSpec } from './fields.ts';
import { planCards } from './plan.ts';
import { readState, writeState } from './state.ts';

/** What the human approves; stored in the request and used unchanged to create. */
const createSchema = z.object({
  connection_id: z.string(),
  name: z.string(),
  owner: z.string(),
  private: z.boolean(),
  template_repo: z.string(),
  path: z.string().nullable(),
  description: z.string(),
});

export function createRepoRequest(ctx: AppContext, card: Card, plan: string): ApprovalInput {
  const found = newProjectSpec(ctx, card);
  if ('missing' in found) throw new Error(`Es fehlt ${found.missing.join(', ')}.`);
  const { spec } = found;
  const create: z.infer<typeof createSchema> = {
    connection_id: spec.connection.id,
    name: spec.name,
    owner: spec.owner,
    private: spec.private,
    template_repo: spec.template_repo,
    path: spec.path,
    description: (card.body.trim().split('\n')[0] ?? '').slice(0, 300),
  };
  const details = {
    Repository: `${spec.owner || '(Konto des Tokens)'}/${spec.name}`,
    Anbieter: `${spec.connection.type} (${spec.connection.name})`,
    Sichtbarkeit: spec.private ? 'privat' : 'ÖFFENTLICH',
    Vorlage: spec.template_repo || 'keine (leeres Repository)',
    Ort: spec.path ?? `<projects_root des Runners>/${spec.name}`,
    Beschreibung: create.description,
  };
  return {
    kind: 'create_repo',
    title: `Repository „${spec.name}“ anlegen`,
    text: plan,
    request: {
      preview: 'plan',
      text: plan,
      details,
      new_project: create,
      hash: callHash('werkbank', 'create_repo', { ...create, text: plan }),
    },
  };
}

function freeSlug(ctx: AppContext, name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '')
      .slice(0, 36) || 'projekt';
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    if (!ctx.repos.projects.findBySlug(slug)) return slug;
  }
}

/** Creates the repository, then the project with the standard columns. Once per card. */
export async function createProject(
  ctx: AppContext,
  approval: Approval,
  actor: Actor,
): Promise<void> {
  if (readState(ctx, approval.card_id)) return;
  const wanted = createSchema.parse(approval.request.new_project);
  const git = gitService(ctx);
  const { provider, type } = git.providerFor(wanted.connection_id, 'git.create_repo');
  const [templateOwner, templateName] = splitRepo(wanted.template_repo);
  // Fails if the name is taken: an existing repository is never adopted.
  const info = await provider.createRepo({
    name: wanted.name,
    private: wanted.private,
    description: wanted.description,
    ...(wanted.owner ? { owner: wanted.owner } : {}),
    ...(templateName ? { template: { owner: templateOwner, name: templateName } } : {}),
  });

  const project: Project = ctx.db.transaction((tx) => {
    const repos = createRepositories(tx);
    const last = repos.projects.listSorted().at(-1);
    const created = repos.projects.create({
      slug: freeSlug(ctx, info.name),
      name: wanted.name,
      description: wanted.description,
      icon: null,
      color: null,
      defaults: {},
      rules: '',
      sort: sortKeyBetween(last?.sort ?? null, null),
    });
    let sort: string | null = null;
    for (const column of defaultColumns(approval.request.locale === 'en' ? 'en' : 'de')) {
      sort = sortKeyBetween(sort, null);
      repos.columns.create({ ...column, project_id: created.id, sort });
    }
    return created;
  });
  const repo = ctx.repos.projectRepos.create({
    project_id: project.id,
    connection_id: wanted.connection_id,
    provider: type as 'github' | 'gitea' | 'gitlab',
    owner: info.owner,
    name: info.name,
    default_branch: info.default_branch,
    // Hosts give https addresses; only a stand-in in tests is a folder.
    local_path: isAbsolute(info.clone_url) ? info.clone_url : null,
    runner_paths: {},
    primary: true,
  });
  writeState(ctx, approval.card_id, {
    project_id: project.id,
    repo_id: repo.id,
    name: info.name,
    path: wanted.path,
    repo_url: info.html_url,
    from_template: wanted.template_repo !== '',
    plan: String(approval.request.text ?? ''),
    done: false,
  });
  ctx.repos.auditLog.create({
    actor,
    action: 'repo.created',
    target: repo.id,
    details: { repo: info.full_name, private: info.private, approval_id: approval.id },
  });
  ctx.events.publish({ type: 'project.created', project_id: project.id, data: { project } });
  addSystemComment(ctx, approval.card_id, 'project.repo_created', {
    repo: info.full_name,
    url: info.html_url,
  });
}

function splitRepo(full: string): [string, string] {
  const at = full.lastIndexOf('/');
  return at < 0 ? ['', ''] : [full.slice(0, at), full.slice(at + 1)];
}

/** Step 4: the first cards of the plan, once the skeleton run succeeded. */
export function finishProject(ctx: AppContext, card: Card): void {
  if (card.kind !== 'new_project') return;
  const state = readState(ctx, card.id);
  if (!state || state.done) return;
  writeState(ctx, card.id, { ...state, done: true });
  const project = ctx.repos.projects.get(state.project_id);
  if (!project) return;
  const backlog = ctx.repos.columns.listByProject(project.id).find((c) => c.role === 'backlog');
  if (backlog) {
    for (const { title, body } of planCards(state.plan)) {
      createCard(ctx, project, { column_id: backlog.id, title, body }, 'system');
    }
  }
  addSystemComment(ctx, card.id, 'project.board_created', { path: `/projects/${project.slug}` });
}

export function newProjectMarker(ctx: AppContext, card: Card): JsonRecord {
  const state = card.kind === 'new_project' ? readState(ctx, card.id) : null;
  if (!state) return {};
  const marker: NewProjectMarker = {
    name: state.name,
    repo_url: state.repo_url,
    path: state.path,
    empty: !state.from_template && !state.done,
  };
  return { [NEW_PROJECT_KEY]: marker, [LEGACY_NEW_PROJECT_KEY]: marker };
}

export function newProjectPrompt(ctx: AppContext, card: Card): PromptInput['newProject'] {
  if (card.kind !== 'new_project') return undefined;
  const state = readState(ctx, card.id);
  if (state) {
    const empty = !state.from_template && !state.done;
    return { phase: 'code', name: state.name, plan: state.plan, empty };
  }
  const found = newProjectSpec(ctx, card);
  const spec = 'spec' in found ? found.spec : null;
  return {
    phase: 'plan',
    name: spec?.name ?? card.title,
    template: spec?.template ?? 'agent',
    templateRepo: spec?.template_repo ?? '',
  };
}
