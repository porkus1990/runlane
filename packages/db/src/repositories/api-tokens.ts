import { eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { apiTokens } from '../schema/api-tokens.ts';
import { crud } from './crud.ts';

export function apiTokenRepository(db: Db) {
  const base = crud(db, apiTokens);
  return {
    ...base,
    findByHash: (hash: string) => base.findOne(eq(apiTokens.hash, hash)),
  };
}
