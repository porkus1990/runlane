import { and, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { memberships, identities } from '../schema/access.ts';
import { crud } from './crud.ts';

export function accessRepository(db: Db) {
  const members = crud(db, memberships);
  const accounts = crud(db, identities);
  return {
    members,
    accounts,
    identity: (user: string) => accounts.findOne(eq(identities.user_id, user)),
    bySubject: (issuer: string, sub: string) =>
      accounts.findOne(and(eq(identities.issuer, issuer), eq(identities.subject, sub))),
    projects: (user: string) => members.list(eq(memberships.user_id, user)),
    membership: (user: string, project: string) =>
      members.findOne(and(eq(memberships.user_id, user), eq(memberships.project_id, project))),
  };
}
