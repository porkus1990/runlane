import { DEFAULT_COLUMNS, type Project, type ProjectCreate } from '@werkbank/shared';
import { generateKeyBetween } from 'fractional-indexing';
import type { DatabaseHandle } from './database.ts';
import { auditLogRepository } from './repositories/audit-log.ts';
import { columnRepository } from './repositories/columns.ts';
import { projectRepository } from './repositories/projects.ts';

export interface ProjectData {
  listSorted(): Promise<Project[]>;
  /** Commits the project, standard columns and audit entry together. An existing slug returns undefined. */
  createWithBoard(input: ProjectCreate, actor: string): Promise<Project | undefined>;
}

export function sqliteProjectData(db: DatabaseHandle): ProjectData {
  const projects = projectRepository(db);
  return {
    async listSorted() {
      return projects.listSorted();
    },
    async createWithBoard(input, actor) {
      return db.transaction(
        (tx) => {
          const projectsInTx = projectRepository(tx);
          if (projectsInTx.findBySlug(input.slug)) return undefined;
          const last = projectsInTx.listSorted().at(-1);
          const project = projectsInTx.create({
            ...input,
            sort: generateKeyBetween(last?.sort ?? null, null),
          });
          const columns = columnRepository(tx);
          let sort: string | null = null;
          for (const column of DEFAULT_COLUMNS) {
            sort = generateKeyBetween(sort, null);
            columns.create({ ...column, project_id: project.id, sort });
          }
          auditLogRepository(tx).create({ actor, action: 'project.created', target: project.id });
          return project;
        },
        { behavior: 'immediate' },
      );
    },
  };
}
