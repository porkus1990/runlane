import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { projectRepos } from '../schema/project-repos.ts';
import { crud } from './crud.ts';

export function projectRepoRepository(db: Db) {
  const base = crud(db, projectRepos);
  return {
    ...base,
    listByProject: (projectId: string) => base.list(eq(projectRepos.project_id, projectId)),
  };
}
