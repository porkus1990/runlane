import { index, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { baseColumns } from './common.ts';

/**
 * Open sign-in and connect flows (OIDC, Google) between "start" and "return". `key_hash` is the
 * hash of the browser-held handle (cookie or `state`), `ip_hash` a keyed hash of the client
 * address; neither the handle nor the address is stored. `verifier_sealed` is the encrypted PKCE
 * verifier. Rows live five minutes, are consumed once and purged.
 */
export const authPending = sqliteTable(
  'auth_pending',
  {
    ...baseColumns(),
    purpose: text({ enum: ['oidc', 'google'] }).notNull(),
    key_hash: text().notNull(),
    ip_hash: text().notNull(),
    state: text().notNull(),
    nonce: text(),
    verifier_sealed: text().notNull(),
    /** Hash of the session the flow is bound to (Google); null where the cookie is the binding. */
    session_hash: text(),
    /** Purpose-specific data as JSON (Google: connection id and scopes; OIDC: max_age). */
    payload: text().notNull().default('{}'),
    expires_at: text().notNull(),
  },
  (t) => [
    uniqueIndex('auth_pending_key_idx').on(t.purpose, t.key_hash),
    index('auth_pending_ip_idx').on(t.ip_hash),
    index('auth_pending_expires_idx').on(t.expires_at),
  ],
);
