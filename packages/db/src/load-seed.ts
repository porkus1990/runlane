/**
 * Synthetic data set for the load test (HT-3): `node load-seed.ts <database file> [--projects N]
 * [--cards N] [--events N] [--runs N]`. Writes plain rows with prepared statements in a few big
 * transactions, so 10 000 cards and 100 000 run events take seconds. Never used by the server.
 * The data is invented ("Lasttest ..."), contains no personal data and is deleted with its folder.
 */
import { monotonicFactory } from 'ulid';
import { generateKeyBetween } from 'fractional-indexing';
import { DEFAULT_COLUMNS, DEFAULT_SETTINGS } from '@runlane/shared';
import { openDatabase } from './database.ts';

const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith('--'));
const flag = (name: string, fallback: number): number => {
  const at = argv.indexOf(`--${name}`);
  const value = at >= 0 ? Number(argv[at + 1]) : fallback;
  if (!Number.isInteger(value) || value < 0) throw new Error(`--${name} needs a whole number`);
  return value;
};
if (!file) throw new Error('usage: load-seed.ts <database file> [--projects N] [--cards N]');
const projects = flag('projects', 5);
const cards = flag('cards', 10_000);
const events = flag('events', 100_000);
const runs = flag('runs', Math.max(1, Math.floor(cards / 5)));

const ulid = monotonicFactory();
const handle = openDatabase(file);
const sql = handle.$client;
const now = new Date().toISOString();
const json = JSON.stringify;
const KINDS = ['code', 'research', 'action'] as const;
const PRIORITIES = ['niedrig', 'mittel', 'hoch'] as const;
const FINISHED = ['succeeded', 'succeeded', 'failed', 'cancelled'] as const;
const EVENT_TYPES = ['log', 'log', 'log', 'tool_call', 'tool_result', 'message'] as const;

const insertSetting = sql.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
const insertProject = sql.prepare(
  'INSERT INTO projects (id, created_at, updated_at, slug, name, description, sort, next_card_number) VALUES (?,?,?,?,?,?,?,?)',
);
const insertColumn = sql.prepare(
  'INSERT INTO columns (id, created_at, updated_at, project_id, name, sort, role, trigger) VALUES (?,?,?,?,?,?,?,?)',
);
const insertCard = sql.prepare(
  'INSERT INTO cards (id, created_at, updated_at, project_id, column_id, number, title, body, kind, priority, labels, acceptance, sort, archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
);
const insertRun = sql.prepare(
  'INSERT INTO runs (id, created_at, updated_at, card_id, attempt, status, executor, prompt, started_at, finished_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
);
const insertRunEvent = sql.prepare(
  'INSERT INTO run_events (id, created_at, updated_at, run_id, seq, type, payload) VALUES (?,?,?,?,?,?,?)',
);
const insertCardEvent = sql.prepare(
  'INSERT INTO card_events (id, created_at, updated_at, card_id, type, actor, payload) VALUES (?,?,?,?,?,?,?)',
);
const insertComment = sql.prepare(
  'INSERT INTO card_comments (id, created_at, updated_at, card_id, author, body, kind) VALUES (?,?,?,?,?,?,?)',
);

interface CardRow {
  id: string;
  archived: boolean;
}
const allCards: CardRow[] = [];

sql.transaction(() => {
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(key, json(value));
  let projectSort: string | null = null;
  for (let p = 0; p < projects; p++) {
    projectSort = generateKeyBetween(projectSort, null);
    const projectId = ulid();
    const share = Math.floor(cards / projects) + (p < cards % projects ? 1 : 0);
    insertProject.run(
      projectId,
      now,
      now,
      `last-${p + 1}`,
      `Lasttest ${p + 1}`,
      'Synthetischer Datensatz',
      projectSort,
      share + 1,
    );
    let columnSort: string | null = null;
    const columnIds = DEFAULT_COLUMNS.map((column) => {
      columnSort = generateKeyBetween(columnSort, null);
      const id = ulid();
      insertColumn.run(
        id,
        now,
        now,
        projectId,
        column.name,
        columnSort,
        column.role,
        column.trigger ? json(column.trigger) : null,
      );
      return id;
    });
    const lastSort: (string | null)[] = columnIds.map(() => null);
    for (let n = 1; n <= share; n++) {
      const col = n % columnIds.length;
      lastSort[col] = generateKeyBetween(lastSort[col] ?? null, null);
      // The "done" column holds archived cards, the rest is spread evenly: a realistic board.
      const archived = col === columnIds.length - 1 && n % 2 === 0;
      const id = ulid();
      insertCard.run(
        id,
        now,
        now,
        projectId,
        columnIds[col],
        n,
        `Lasttest-Karte ${p + 1}-${n}`,
        `Beschreibung der synthetischen Karte ${n}.`,
        KINDS[n % KINDS.length],
        PRIORITIES[n % PRIORITIES.length],
        json([`l${n % 7}`]),
        '- Synthetisch',
        lastSort[col],
        archived ? 1 : 0,
      );
      allCards.push({ id, archived });
    }
  }
})();

const open = allCards.filter((c) => !c.archived);
const attempts = new Map<string, number>();
const runIds: string[] = [];
sql.transaction(() => {
  for (let r = 0; r < runs && open.length > 0; r++) {
    const card = open[r % open.length]!;
    const attempt = (attempts.get(card.id) ?? 0) + 1;
    attempts.set(card.id, attempt);
    // A few queued runs and, for the restart check, a few "running" runs without runner or lease.
    const status = r < 20 ? 'queued' : r < 24 ? 'running' : FINISHED[r % FINISHED.length]!;
    const finished = !['queued', 'running'].includes(status);
    const id = ulid();
    insertRun.run(
      id,
      now,
      now,
      card.id,
      attempt,
      status,
      'claude',
      'Synthetischer Auftrag',
      status === 'queued' ? null : now,
      finished ? now : null,
    );
    runIds.push(id);
  }
})();

sql.transaction(() => {
  const seqs = new Map<string, number>();
  for (let e = 0; e < events && runIds.length > 0; e++) {
    const runId = runIds[e % runIds.length]!;
    const seq = (seqs.get(runId) ?? 0) + 1;
    seqs.set(runId, seq);
    insertRunEvent.run(
      ulid(),
      now,
      now,
      runId,
      seq,
      EVENT_TYPES[e % EVENT_TYPES.length],
      json({ text: `Synthetische Ausgabe ${e}` }),
    );
  }
  // Card history and comments in proportion, so opening a card reads realistic row counts.
  for (let i = 0; i < allCards.length; i++) {
    const card = allCards[i]!;
    insertCardEvent.run(ulid(), now, now, card.id, 'created', 'system', '{}');
    if (i % 4 === 0)
      insertComment.run(ulid(), now, now, card.id, 'system', 'Synthetischer Kommentar', 'comment');
  }
})();

handle.$client.pragma('wal_checkpoint(TRUNCATE)');
handle.$client.close();
process.stdout.write(
  JSON.stringify({ projects, cards: allCards.length, runs: runIds.length, events }) + '\n',
);
