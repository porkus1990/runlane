import { and, eq, ne } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { memberships, identities } from '../schema/access.ts';
import { users } from '../schema/users.ts';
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
    /** Whether anyone but the owner is a member of the project (of any project without one). */
    sharedProject: (project?: string): boolean =>
      !!db
        .select({ id: memberships.id })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.user_id))
        .where(
          and(
            project === undefined ? undefined : eq(memberships.project_id, project),
            ne(users.role, 'owner'),
          ),
        )
        .limit(1)
        .get(),
    membership: (user: string, project: string) =>
      members.findOne(and(eq(memberships.user_id, user), eq(memberships.project_id, project))),
  };
}
