/** Size limits every connector must respect (and the engine enforces on what it receives). */
export const SYNC_LIMITS = {
  /** Boards per `listBoards` page. */
  maxBoardsPerPage: 100,
  /** Items per `pull` page. */
  maxItemsPerPage: 200,
  /** Changes per `push` call. */
  maxChangesPerPush: 100,
  /** Comments carried by one item. */
  maxCommentsPerItem: 100,
  /** Fields per item. */
  maxFieldsPerItem: 100,
  /** Serialized size of one field value or comment body, in bytes (UTF-8 JSON). */
  maxFieldBytes: 64 * 1024,
  /** Length of ids, versions and cursors. */
  maxIdLength: 512,
  maxCursorLength: 2048,
  maxNameLength: 500,
} as const;
