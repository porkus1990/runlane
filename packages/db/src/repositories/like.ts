import { sql, type SQL } from 'drizzle-orm';

/** Longest search text the listing queries accept. */
export const MAX_SEARCH_LENGTH = 200;

/** `%needle%` with the LIKE wildcards of the needle escaped (escape character `\`). */
export const containsPattern = (needle: string): string =>
  '%' + needle.slice(0, MAX_SEARCH_LENGTH).replace(/[\\%_]/g, (c) => '\\' + c) + '%';

/** Case-insensitive (ASCII) substring match of any expression against the needle. */
export const likeAny = (needle: string, ...expressions: SQL[]): SQL => {
  const pattern = containsPattern(needle);
  return sql.join(
    expressions.map((expression) => sql`${expression} LIKE ${pattern} ESCAPE '\\'`),
    sql` OR `,
  );
};
