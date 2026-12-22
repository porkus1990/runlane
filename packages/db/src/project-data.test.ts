import { DEFAULT_COLUMNS, projectSchema, type ProjectCreate } from '@werkbank/shared';
import { asc } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { openDatabase } from './database.ts';
import { sqliteProjectData, type ProjectData } from './project-data.ts';
import { auditLogRepository } from './repositories/audit-log.ts';
import { columnRepository } from './repositories/columns.ts';
import { columns } from './schema/columns.ts';

interface ProjectDataFixture {
  projects: ProjectData;
  columns(): Promise<{ project_id: string; name: string; role: string }[]>;
  auditEntries(): Promise<{ actor: string; action: string; target: string | null }[]>;
  failAuditWrites(): Promise<() => Promise<void>>;
  close(): Promise<void>;
}

const first: ProjectCreate = { slug: 'z-first', name: 'First project' };
const second: ProjectCreate = { slug: 'a-second', name: 'Second project' };
const actor = 'fixture-owner';

function projectDataContract(driver: string, openFixture: () => Promise<ProjectDataFixture>) {
  describe(`${driver} project data contract`, () => {
    let fixture: ProjectDataFixture;
    beforeEach(async () => {
      fixture = await openFixture();
    });
    afterEach(async () => fixture.close());

    test('returns committed project data in board order with persisted columns and audit', async () => {
      expect(await fixture.projects.listSorted()).toEqual([]);
      const created = projectSchema.parse(await fixture.projects.createWithBoard(first, actor));
      const later = projectSchema.parse(await fixture.projects.createWithBoard(second, actor));

      expect(await fixture.projects.listSorted()).toEqual([created, later]);
      expect(
        (await fixture.columns()).filter((column) => column.project_id === created.id),
      ).toEqual(DEFAULT_COLUMNS.map(({ name, role }) => ({ project_id: created.id, name, role })));
      expect(await fixture.auditEntries()).toEqual(
        expect.arrayContaining([
          {
            actor,
            action: 'project.created',
            target: created.id,
          },
        ]),
      );
    });

    test('competing requests for one slug write a single board and audit entry', async () => {
      const results = await Promise.all([
        fixture.projects.createWithBoard(first, actor),
        fixture.projects.createWithBoard(first, actor),
      ]);
      const committed = results.filter((project) => project !== undefined);
      expect(committed).toHaveLength(1);
      expect(await fixture.projects.listSorted()).toEqual(committed);
      expect(await fixture.columns()).toHaveLength(DEFAULT_COLUMNS.length);
      expect(await fixture.auditEntries()).toHaveLength(1);
    });

    test('a failed final audit write rolls back the project and its columns and permits retry', async () => {
      const restoreAuditWrites = await fixture.failAuditWrites();
      try {
        await expect(fixture.projects.createWithBoard(first, actor)).rejects.toThrow();
        expect(await fixture.projects.listSorted()).toEqual([]);
        expect(await fixture.columns()).toEqual([]);
        expect(await fixture.auditEntries()).toEqual([]);
      } finally {
        await restoreAuditWrites();
      }
      expect(await fixture.projects.createWithBoard(first, actor)).toMatchObject(first);
      expect(await fixture.columns()).toHaveLength(DEFAULT_COLUMNS.length);
      expect(await fixture.auditEntries()).toHaveLength(1);
    });
  });
}

projectDataContract('SQLite', async () => {
  const db = openDatabase(':memory:');
  const projects = sqliteProjectData(db);
  return {
    projects,
    async columns() {
      return columnRepository(db)
        .list(undefined, asc(columns.sort))
        .map(({ project_id, name, role }) => ({ project_id, name, role }));
    },
    async auditEntries() {
      return auditLogRepository(db)
        .list()
        .map(({ actor, action, target }) => ({ actor, action, target }));
    },
    async failAuditWrites() {
      db.$client.exec(`CREATE TEMP TRIGGER fail_project_audit BEFORE INSERT ON audit_log
        WHEN NEW.action = 'project.created' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END`);
      return async () => {
        db.$client.exec('DROP TRIGGER fail_project_audit');
      };
    },
    async close() {
      db.$client.close();
    },
  };
});
