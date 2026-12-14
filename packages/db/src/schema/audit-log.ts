import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { JsonRecord } from '@werkbank/shared';
import { baseColumns } from './common.ts';

export const auditLog = sqliteTable(
  'audit_log',
  {
    ...baseColumns(),
    actor: text().notNull(),
    action: text().notNull(),
    target: text(),
    details: text({ mode: 'json' }).$type<JsonRecord>().notNull().default({}),
  },
  (t) => [index('audit_log_created').on(t.created_at)],
);
