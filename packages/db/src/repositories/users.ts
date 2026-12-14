import { count, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { users } from '../schema/users.ts';
import { crud } from './crud.ts';

export function userRepository(db: Db) {
  const base = crud(db, users);
  return {
    ...base,
    findByEmail: (email: string) => base.findOne(eq(users.email, email.toLowerCase())),
    count: () => db.select({ n: count() }).from(users).get()?.n ?? 0,
  };
}
