/**
 * Compile-time check: every table row has exactly the shape of its Zod entity in `@runlane/shared`.
 * `tsc` fails here as soon as schema and table drift apart.
 */
import type * as s from '@runlane/shared';
import type * as t from './schema/index.ts';

type Flat<T> = { [K in keyof T]-?: T[K] };
type Same<A, B> = [Flat<A>] extends [Flat<B>]
  ? [Flat<B>] extends [Flat<A>]
    ? true
    : false
  : false;
type Check<T extends true> = T;

export type TypeSync = [
  Check<Same<typeof t.users.$inferSelect, s.User>>,
  Check<Same<typeof t.sessions.$inferSelect, s.Session>>,
  Check<Same<typeof t.apiTokens.$inferSelect, s.ApiToken>>,
  Check<Same<typeof t.settings.$inferSelect, s.Setting>>,
  Check<Same<typeof t.projects.$inferSelect, s.Project>>,
  Check<Same<typeof t.projectRepos.$inferSelect, s.ProjectRepo>>,
  Check<Same<typeof t.columns.$inferSelect, s.Column>>,
  Check<Same<typeof t.cards.$inferSelect, s.Card>>,
  Check<Same<typeof t.cardComments.$inferSelect, s.CardComment>>,
  Check<Same<typeof t.cardEvents.$inferSelect, s.CardEvent>>,
  Check<Same<typeof t.attachments.$inferSelect, s.Attachment>>,
  Check<Same<typeof t.runs.$inferSelect, s.Run>>,
  Check<Same<typeof t.runEvents.$inferSelect, s.RunEventRecord>>,
  Check<Same<typeof t.runMessages.$inferSelect, s.RunMessage>>,
  Check<Same<typeof t.approvals.$inferSelect, s.Approval>>,
  Check<Same<typeof t.jobs.$inferSelect, s.Job>>,
  Check<Same<typeof t.runners.$inferSelect, s.Runner>>,
  Check<Same<typeof t.connections.$inferSelect, s.Connection>>,
  Check<Same<typeof t.secrets.$inferSelect, s.Secret>>,
  Check<Same<typeof t.plugins.$inferSelect, s.Plugin>>,
  Check<Same<typeof t.auditLog.$inferSelect, s.AuditLogEntry>>,
];
