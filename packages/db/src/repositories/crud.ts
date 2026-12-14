import { eq, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from '../database.ts';

type BaseTable = SQLiteTable & { id: SQLiteColumn };

/** CRUD shared by all entity repositories. */
export function crud<T extends BaseTable>(db: Db, table: T) {
  type Row = T['$inferSelect'];
  type Insert = T['$inferInsert'];
  // Drizzle cannot type its query builder over a generic table; the public signature stays typed.
  const t = table as BaseTable;

  return {
    create(values: Insert): Row {
      return db
        .insert(t)
        .values(values as BaseTable['$inferInsert'])
        .returning()
        .get() as Row;
    },
    get(id: string): Row | undefined {
      return db.select().from(t).where(eq(t.id, id)).get() as Row | undefined;
    },
    findOne(where: SQL | undefined): Row | undefined {
      return db.select().from(t).where(where).limit(1).get() as Row | undefined;
    },
    list(where?: SQL, ...orderBy: (SQL | SQLiteColumn)[]): Row[] {
      return db
        .select()
        .from(t)
        .where(where)
        .orderBy(...(orderBy.length > 0 ? orderBy : [t.id]))
        .all() as Row[];
    },
    update(id: string, patch: Partial<Insert>): Row | undefined {
      return db
        .update(t)
        .set(patch as Partial<BaseTable['$inferInsert']>)
        .where(eq(t.id, id))
        .returning()
        .get() as Row | undefined;
    },
    delete(id: string): boolean {
      return db.delete(t).where(eq(t.id, id)).returning().all().length > 0;
    },
  };
}
