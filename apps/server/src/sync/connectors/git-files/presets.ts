/**
 * Ready-made data for `git-files` (SY-8). Nothing here is code: a connector preset (where the files are and how a
 * card is read) and a stored link mapping (how the fields land on a Runlane card) for the board files of the Personal
 * Cockpit (`board/projects/<slug>.json`, `board/overview.json`, `board/log.json`). Roles of a card follow the rules of
 * the former Cockpit import so that both give the same cards.
 */

/** Words that are no person: a card of these (or without `wer`) is not waiting for a human. */
const AGENT_NAMES = '^(?:claude|codex|chatgpt|gemini|agent|auto|niemand|offen|unassigned)\\b';
/** A first name, optionally followed by "kurz" (cockpit exports use it for personal assignments). */
const PERSON = "^[\\p{L}][\\p{L}'-]*(?:\\s+kurz)?$";

const personal = [
  { path: 'wer', matches: PERSON },
  { path: 'wer', notMatches: AGENT_NAMES },
];

/**
 * Keys of a card that have a fixed place (a field or a section of its own) and therefore do not appear in the
 * "rest" list of the text: a change of one of them must not look like a change of the text.
 */
const PLACED = [
  'id',
  'column',
  'title',
  'priority',
  'evidence',
  'source',
  'updated',
  'attention',
  'wer',
  'wann',
  'check',
  'runlane_card',
];

export const PERSONAL_COCKPIT_PRESET = {
  pathPattern: 'board/projects/*.json',
  format: 'json',
  boardOrder: { path: 'board/overview.json', list: 'projects[]', key: 'slug' },
  mapping: {
    boardName: 'title',
    columns: 'columns[]',
    columnId: 'id',
    columnTitle: 'title',
    cards: 'cards[]',
    cardId: 'id',
    cardColumn: 'column',
    fields: {
      title: 'title',
      priority: 'priority',
      type: 'type',
      wer: 'wer',
      check: 'check',
      attention: 'attention',
      wann: 'wann',
      updated: 'updated',
      evidence: 'evidence',
      source: 'source',
      runlane_card: 'runlane_card',
    },
    derived: {
      role: {
        kind: 'rules',
        rules: [
          { when: [{ path: '$group', matches: '^erledigt' }], value: 'done' },
          // Postponed comes first: "waiting" is only for what a person can do now.
          { when: [{ path: 'wann', present: true }], value: 'backlog' },
          { when: personal, value: 'waiting' },
          { when: [{ path: '$group', matches: 'entscheidung|wartet auf dich' }], value: 'waiting' },
        ],
        default: 'todo',
        write: {
          path: 'column',
          // These columns count as "todo" only for lack of a rule; a card is never moved there for it.
          notByDefault:
            'fertig|läuft|in arbeit|laufende|entschieden|gebaut|abgeschlossen|rechtlich|^recht$|später|gefunden',
          create: { done: 'Erledigt' },
        },
      },
      kind: { kind: 'rules', rules: [{ when: personal, value: 'action' }], default: 'code' },
      labels: { kind: 'list', constants: ['cockpit'], paths: ['type', 'check'] },
      text: {
        kind: 'text',
        sections: [
          { title: 'Woran erkannt', path: 'evidence' },
          { title: 'Quelle', path: 'source' },
        ],
        // The column title is not repeated here: moving a card in the source must not change its text.
        rest: { title: 'Aus dem Cockpit', exclude: PLACED },
      },
    },
  },
  /** Only the column and the back reference may be written, whatever a mapping asks for. */
  allowWrite: ['role', 'runlane_card'],
  /** `wer` says who works on a card; Runlane never writes it. */
  protected: ['wer'],
  writeMode: 'pull_request',
  changeLog: { path: 'board/log.json', limit: 300, by: 'runlane', kind: 'Sync' },
} as const;

export const GIT_FILES_PRESETS: Record<string, typeof PERSONAL_COCKPIT_PRESET> = {
  'personal-cockpit': PERSONAL_COCKPIT_PRESET,
};

/**
 * Link mapping "Personal Cockpit" (a `SyncMapping`): import by default; for `two_way` only the column (through the
 * derived `role`) and a back reference may be written, `wer` never.
 */
export const PERSONAL_COCKPIT_MAPPING = {
  status_field: 'role',
  statuses: [
    { external: 'backlog', target: { role: 'backlog' } },
    { external: 'todo', target: { role: 'todo' } },
    { external: 'waiting', target: { role: 'waiting' } },
    { external: 'done', target: { role: 'done' } },
  ],
  fields: [
    { external: 'title', target: { field: 'title' } },
    { external: 'text', target: { field: 'text' } },
    { external: 'priority', target: { field: 'priority' } },
    { external: 'labels', target: { field: 'labels' } },
    { external: 'kind', target: { field: 'type' } },
    { external: 'wer', target: { custom: 'wer' } },
    { external: 'check', target: { custom: 'check' } },
    { external: 'attention', target: { custom: 'attention' } },
    { external: 'wann', target: { custom: 'wann' } },
    { external: 'updated', target: { custom: 'updated' } },
    { external: 'evidence', target: { custom: 'evidence' } },
    { external: 'source', target: { custom: 'source' } },
    { external: 'runlane_card', target: { custom: 'runlane_card' } },
  ],
  writable: ['role', 'runlane_card'],
  protected: ['wer'],
  allow_trigger_columns: false,
} as const;
