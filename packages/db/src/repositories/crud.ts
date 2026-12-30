import { eq, sql, type SQL } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from '../database.ts';

type BaseTable = SQLiteTable & { id: SQLiteColumn };

/** Reuse the compiled lookup on this connection. The result always comes from
 * SQLite, including changes inside the caller's current transaction. */
export function lookup<T extends BaseTable>(db: Db, table: T, key: SQLiteColumn) {
  const prepare = () =>
    db
      .select()
      .from(table as BaseTable)
      .where(eq(key, sql.placeholder('key')))
      .limit(1)
      .prepare();
  let query: ReturnType<typeof prepare> | undefined;
  return (key: string) => {
    query ??= prepare();
    return query.get({ key }) as T['$inferSelect'] | undefined;
  };
}

/** The same for the rows a condition on `sql.placeholder('key')` selects. */
export function lookupAll<T extends BaseTable>(
  db: Db,
  table: T,
  where: SQL | undefined,
  orderBy: SQL,
) {
  const prepare = () =>
    db
      .select()
      .from(table as BaseTable)
      .where(where)
      .orderBy(orderBy)
      .prepare();
  let query: ReturnType<typeof prepare> | undefined;
  return (key: string) => {
    query ??= prepare();
    return query.all({ key }) as T['$inferSelect'][];
  };
}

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
    get: lookup(db, table, t.id),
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
