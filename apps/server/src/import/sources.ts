/** Where repositories come from and which belong together (PLAN 10.1 steps 1 and 2). */
import { pathKey, type FoundRepo } from '@werkbank/runner-core';
import type { ImportGroup, ImportRepo } from './types.ts';

const NAME = /^[A-Za-z0-9_.-]+$/;
const valid = (part: string) => NAME.test(part) && part !== '.' && part !== '..';

/** `owner/name` and GitHub addresses (https, ssh, scp-like); `null` for everything else. */
export function parseGithubRepo(input: string): { owner: string; name: string } | null {
  const text = input.trim();
  const url =
    /^(?:(?:https?|ssh|git):\/\/(?:[^/@]*@)?(?:www\.)?github\.com(?::\d+)?\/|git@github\.com:)(.+)$/i.exec(
      text,
    );
  // Addresses may carry more path (`/tree/main`); a plain entry is exactly `owner/name`.
  const parts = (url?.[1] ?? text).replace(/[?#].*$/, '').split('/');
  if (!url && parts.length !== 2) return null;
  const owner = parts[0] ?? '';
  const name = (parts[1] ?? '').replace(/\.git$/i, '');
  return valid(owner) && valid(name) ? { owner, name } : null;
}

export const githubKey = (owner: string, name: string) => `github:${owner}/${name}`.toLowerCase();

/** A folder found by a runner; with a GitHub origin it counts as that repository. */
export function folderRepo(found: FoundRepo, runnerId: string): ImportRepo {
  const github = found.origin ? parseGithubRepo(found.origin) : null;
  const common = {
    description: '',
    language: null,
    default_branch: found.default_branch,
    connection_id: null,
    local_path: found.path,
    runner_id: runnerId,
  };
  return github
    ? { ...common, ...github, key: githubKey(github.owner, github.name), provider: 'github' }
    : {
        ...common,
        key: `local:${runnerId}:${found.path}`,
        provider: 'local',
        owner: '',
        name: found.name,
      };
}

/** Owner used for the mirror of an analysis, so that equal folder names do not collide. */
export const mirrorOwner = (repo: ImportRepo) =>
  repo.provider === 'local' ? `folder-${pathKey(repo.local_path ?? repo.key)}` : repo.owner;

const PART =
  /[-_.](app|infra|infrastructure|web|website|api|server|backend|frontend|mobile|desktop|android|ios|client|docs|landing|site|deploy|ops|service)$/;

/** `food`, `food-app` and `food-infra` share the base `food`. */
export function baseName(name: string): string {
  let base = name.toLowerCase();
  while (PART.test(base)) base = base.replace(PART, '');
  return base;
}

export function slugify(name: string, taken: ReadonlySet<string> = new Set()): string {
  const plain =
    name
      .toLowerCase()
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^[^a-z]+|-+$/g, '')
      .slice(0, 36)
      .replace(/-+$/, '') || 'projekt';
  let slug = plain;
  for (let n = 2; taken.has(slug); n++) slug = `${plain}-${n}`;
  return slug;
}

export interface GroupingContext {
  /** Project that already has the repository. */
  projectOf(repo: ImportRepo): { id: string; name: string; slug: string } | null;
  takenSlugs: ReadonlySet<string>;
  newId(): string;
}

/**
 * Turns proposed clusters into groups: repositories of an existing project stay with it, every
 * new group gets a free slug.
 */
export function toGroups(
  clusters: ReadonlyArray<{ name: string; repos: ImportRepo[] }>,
  context: GroupingContext,
): ImportGroup[] {
  const taken = new Set(context.takenSlugs);
  const groups: ImportGroup[] = [];
  const byProject = new Map<string, ImportGroup>();
  for (const cluster of clusters) {
    const known = cluster.repos.map((repo) => context.projectOf(repo));
    const projects = [...new Map(known.flatMap((p) => (p ? [[p.id, p] as const] : []))).values()];
    const free = cluster.repos.filter((_repo, i) => !known[i]);
    // Repositories that are not in a project yet join the first project of their cluster.
    projects.forEach((project, index) => {
      const keys = cluster.repos.filter((_r, i) => known[i]?.id === project.id).map((r) => r.key);
      if (index === 0) keys.push(...free.map((r) => r.key));
      const existing = byProject.get(project.id);
      if (existing) return void existing.repo_keys.push(...keys);
      const group = {
        id: context.newId(),
        name: project.name,
        slug: project.slug,
        repo_keys: keys,
        project_id: project.id,
      };
      byProject.set(project.id, group);
      groups.push(group);
    });
    if (projects.length === 0 && free.length > 0) {
      const slug = slugify(cluster.name, taken);
      taken.add(slug);
      groups.push({
        id: context.newId(),
        name: cluster.name,
        slug,
        repo_keys: free.map((r) => r.key),
        project_id: null,
      });
    }
  }
  return groups;
}

/** Proposal from name similarity: same owner and same base name. */
export function clusterByName(repos: ImportRepo[]): { name: string; repos: ImportRepo[] }[] {
  const clusters = new Map<string, ImportRepo[]>();
  for (const repo of repos) {
    const key = `${repo.owner.toLowerCase()}/${baseName(repo.name)}`;
    clusters.set(key, [...(clusters.get(key) ?? []), repo]);
  }
  return [...clusters.values()].map((members) => ({
    name: members.length > 1 ? baseName(members[0]!.name) : members[0]!.name,
    // The repository with the plain name leads (primary repository).
    repos: [...members].sort((a, b) => a.name.length - b.name.length),
  }));
}
