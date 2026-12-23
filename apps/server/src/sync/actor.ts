/**
 * Actor of everything the generic sync writes: `sync:<link id>`. Like `ISSUE_SYNC_ACTOR` it never starts a run
 * (`runs/triggers.ts`), and the push side (SY-3b) must not forward changes made by it (no echo).
 */
export const SYNC_ACTOR_PREFIX = 'sync:';

export const syncActorFor = (linkId: string): string => `${SYNC_ACTOR_PREFIX}${linkId}`;

export const isSyncActor = (actor: string): boolean => actor.startsWith(SYNC_ACTOR_PREFIX);
