import { asc, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { projects } from '../schema/projects.ts';
import { crud } from './crud.ts';

export function projectRepository(db: Db) {
  const base = crud(db, projects);
  return {
    ...base,
    findBySlug: (slug: string) => base.findOne(eq(projects.slug, slug)),
    listSorted: () => base.list(undefined, asc(projects.sort)),
  };
}
