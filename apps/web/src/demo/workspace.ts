/**
 * Isolated training workspace. Every document starts clean. This module has no network
 * or storage dependency, and implements only the operations offered by the workshop.
 */
const templates = [
  ['FAH-24', 0, 'Leere Suche erklären', 'Beschreibung, Repository und Runner fehlen.', 'blocked'],
  ['STU-18', 2, 'Anmeldung vereinfachen', 'Soll Google als Login-Option bleiben?', 'needs_input'],
  ['RAD-42', 1, 'Höhenprofil verbessern', '3 Dateien geändert · 12 Tests bestanden', 'review'],
  ['FAH-23', 0, 'Abfahrtszeiten aktualisieren', 'Codex führt Tests aus.', 'running'],
  ['RAD-39', 1, 'GPX-Import erweitern', 'Claude Code bearbeitet den Import.', 'running'],
  [
    'RAD-44',
    1,
    'Routen offline speichern',
    'Die letzte Route soll auch ohne Netz abrufbar sein.',
    'backlog',
  ],
  [
    'FAH-26',
    0,
    'Verspätungen hervorheben',
    'Verspätungen ab fünf Minuten farblich kennzeichnen.',
    'backlog',
  ],
  [
    'STU-14',
    2,
    'Startseite für Mobilgeräte anpassen',
    'Der Seitenkopf passt sich an schmale Bildschirme an.',
    'done',
  ],
  [
    'RAD-38',
    1,
    'Kartenlegende übersetzen',
    'Alle 14 Einträge sind auf Deutsch und Englisch verfügbar.',
    'done',
  ],
] as const;

const review = {
  url: 'https://github.com/radatlas.app/touren/pull/42',
  sha: '7a2bd01ab'.padEnd(40, '0'),
  base: 'main',
  checks: 'success',
  previewPath: 'radatlas.app/touren/bergsee',
  practice: {
    preview: 'elevation',
    acceptanceNote: 'Die mobile Ansicht wurde noch nicht geprüft.',
    reworkSuggestion: 'Prüfe das Höhenprofil bei 390 Pixel Breite und hänge einen Screenshot an.',
  },
  files: [
    {
      filename: 'src/Height.tsx',
      additions: 1,
      deletions: 1,
      patch: "- return value;\n+ return value + ' m';",
    },
    {
      filename: 'src/Tooltip.tsx',
      additions: 1,
      deletions: 1,
      patch: "- format(height)\n+ format(height) + ' m'",
    },
    {
      filename: 'tests/profile.spec.ts',
      additions: 1,
      deletions: 0,
      patch: "+ expect(label).toBe('960 m')",
    },
  ],
};
const repository = (slug: string) => ({
  id: slug,
  name: slug + '-web',
  owner: slug,
  provider: 'github',
  default_branch: 'main',
  primary: true,
});
const runner = {
  id: 'runner',
  kind: 'embedded',
  status: 'online',
  name: 'studio-linux',
  capabilities: { executors: ['claude-code', 'codex-cli'], tools: [], labels: [] },
  limits: { max_parallel: 4 },
};
const google = ['gmail', 'google-calendar'];
const supported = new Set([
  'github',
  ...google,
  'linear',
  'jira',
  'sentry',
  'n8n',
  'googledrive',
  'notion',
]);
const executorFor = (ref: string) => (ref.startsWith('FAH-') ? 'codex-cli' : 'claude-code');
function createCard(
  ref: string,
  project_id: string,
  title: string,
  hint: string,
  stage: string,
  created_at: string,
) {
  const blocked = stage === 'blocked';
  return {
    id: ref,
    ref,
    title,
    hint,
    project_id,
    created_at,
    status: stage === 'running' || stage === 'needs_input' ? (stage as string) : null,
    body: blocked ? '' : hint,
    role: stage === 'review' || stage === 'done' ? (stage as string) : 'backlog',
    accepted: stage === 'done',
    blocked,
    missingBody: blocked,
    missingRepo: blocked,
    missingRunner: blocked,
    kind: 'code',
    priority: 'mittel',
    column_id: 'backlog',
    labels: [] as string[],
    depends_on: [] as string[],
    schedule: null,
    due_at: null,
    archived: false,
    agent_config: blocked ? {} : { runner_selector: { runner_id: runner.id } },
    acceptance: blocked
      ? 'Zeige bei einer leeren Suche einen Hinweis und einen Link zum Zurücksetzen der Filter.'
      : '',
  };
}
type Card = ReturnType<typeof createCard>;
type Run = {
  id: string;
  card_id: string;
  card: Card;
  executor: string;
  status: string;
  started_at?: string;
  created_at?: string;
  activity?: string;
  result?: object;
};
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** The simulated visitor owns the workspace; missing rights would make it read-only. */
const OWNER = { admin: true, edit: true, manage: true, review: true };

export function createPracticeWorkspace(now = Date.now()) {
  const projects = ['Fahrplan', 'Radatlas', 'Studio'].map((name, i) => ({
    name,
    id: String(i),
    slug: name.toLowerCase(),
    defaults: {},
  }));
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  const cards = templates.map(([ref, p, title, hint, stage]) =>
    createCard(ref, String(p), title, hint, stage, ago(960)),
  );
  const comments = new Map<string, ReturnType<typeof comment>[]>();
  function comment(id: string, kind: string, author: string, body: string) {
    return { id, kind, author, body, created_at: ago(0) };
  }
  const runs: Run[] = [];
  const automation = {
    paused: false,
    spent_today_usd: 4.28,
    daily_budget_usd: 15,
    max_parallel: 4,
    max_runs_per_card_per_day: 10,
    budget_warning: false,
    budget_exhausted: false,
  };
  let nextNumber = 125;
  const connections = new Set(['github', ...google]);
  const repos = new Map(
    projects.map((p) => [p.id, p.slug === 'fahrplan' ? [] : [repository(p.slug)]]),
  );
  function addRun(card: Card, status: string, id: string) {
    const run: Run = { card_id: card.id, card, id, status, executor: executorFor(card.ref) };
    runs.push(run);
    return run;
  }
  for (const card of cards) {
    if (card.status === 'running') {
      const first = executorFor(card.ref) === 'codex-cli';
      Object.assign(addRun(card, 'running', card.ref), {
        started_at: ago(first ? 768 : 381),
        created_at: ago(first ? 3600 : 7200),
        activity: first ? 'tests' : 'editing',
        result: { summary: card.hint },
      });
    } else if (card.status === 'needs_input') {
      addRun(card, 'needs_input', 'question');
      comments.set(card.id, [comment('question', 'question', 'system', card.body)]);
    } else if (card.role === 'review') {
      addRun(card, 'succeeded', 'review').result = {
        revision: review.sha,
        pr_url: review.url,
        summary: 'Achse und Tooltip zeigen die Höhe jetzt in Metern an.',
        tests: {
          passed: true,
          output:
            '12 von 12 Tests bestanden\nEinheit an der Achse sichtbar\nTooltip zeigt Meter an',
        },
        open_points: ['Mobile Ansicht ungeprüft'],
      };
    }
  }
  function resume(card: Card, status: string) {
    Object.assign(card, { role: 'running', status, blocked: false });
    const run = addRun(card, status, 'run-' + runs.length);
    run.created_at = ago(0);
    run.started_at = ago(1);
    return run;
  }
  return function request(path: string, method: string, body?: unknown): unknown {
    const url = new URL(path, 'https://practice.invalid');
    const p = url.pathname.slice(1);
    const [group, id = '', resource, action] = p.split('/');
    const project = projects.find((row) => row.id === id || row.slug === id);
    const item = cards.find((row) => row.id === id);
    const data = record(body);
    if (method === 'GET') {
      switch (p) {
        case 'auth/me':
          return {
            user: {
              id: 'practice-owner',
              name: 'Alex Keller',
              email: 'alex.keller@example.test',
              role: 'owner',
            },
          };
        case 'workspace':
          return { cards };
        case 'projects':
          return { projects: projects.map((row) => ({ ...row, permissions: OWNER })) };
        case 'approvals':
          return { approvals: [] };
        case 'automation':
          return automation;
        case 'cards': {
          const q = url.searchParams.get('q')?.toLowerCase() ?? '';
          // The practice workspace has no archive.
          if (url.searchParams.get('archived') === 'true') return { cards: [] };
          return { cards: cards.filter((c) => (c.title + ' ' + c.ref).toLowerCase().includes(q)) };
        }
        case 'runs':
          return {
            runs: runs
              .filter((r) => ['queued', 'running', 'preparing'].includes(r.status))
              .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '')),
          };
        case 'runners':
          return { runners: [runner] };
        case 'connections/codex-login':
          return { status: 'apiKey' };
        case 'connections/claude-login':
          return { status: 'connected' };
        case 'connections':
          return {
            connections: [
              'google',
              ...[...connections].filter((service) => !google.includes(service)),
            ].map((type) => ({
              type,
              id: 'connection-' + type,
              name: type,
              status: 'ok',
              config: {},
              scopes: type === 'google' ? google : [],
            })),
          };
        case 'plugins':
          return {
            plugins: google.map((plugin_id) => ({
              plugin_id,
              enabled: connections.has(plugin_id),
              description: { ui: [], connections: [{ type: 'google', scopes: [plugin_id] }] },
            })),
          };
        case 'import/repos':
          return {
            repos: [
              {
                repo: {
                  ...repository('fahrplan'),
                  key: 'github:fahrplan/fahrplan-web',
                  connection_id: 'connection-github',
                },
                archived: false,
                imported: null,
              },
            ],
          };
      }
      // The practice run takes no hints; it has none to show either.
      if (group === 'runs' && resource === 'messages')
        return { messages: [], waiting_for_check: false };
      if (group === 'runs' && resource === 'task') {
        const run = runs.find((row) => row.id === id);
        const slug = projects.find((row) => row.id === run?.card.project_id)?.slug;
        if (run && slug) return '/tasks/' + slug + '/' + run.card.ref;
      }
      if (group === 'projects' && project)
        return {
          permissions: OWNER,
          project,
          cards: cards.filter((c) => c.project_id === project.id),
          columns: [{ id: 'backlog', name: 'Backlog', role: 'backlog' }],
          repos: repos.get(project.id),
        };
      if (group === 'cards' && item) {
        if (resource === 'runs')
          return {
            runs: runs.filter((r) => r.card_id === item.id),
            waiting_for: [],
            capacity: { eligible: [runner.id], status: 'online', executor: executorFor(item.id) },
          };
        if (action === 'review' || resource === 'review')
          return item.id === 'RAD-42' ? review : undefined;
        return {
          card: {
            ...item,
            pr: item.id === 'RAD-42' ? { url: review.url, number: 42, state: 'open' } : null,
          },
          comments: comments.get(item.id) ?? [],
          dependencies: [],
          dependents: [],
          events:
            item.id === 'STU-18'
              ? [
                  {
                    type: 'question_options',
                    payload: {
                      question_id: 'question',
                      choices: {
                        options: [
                          {
                            id: 'keep',
                            label: 'Ja, beibehalten',
                            answer: 'Ja, bitte Google als Option beibehalten.',
                          },
                          {
                            id: 'mail',
                            label: 'Nur E-Mail',
                            answer: 'Nein, nur die Anmeldung per E-Mail.',
                          },
                        ],
                      },
                    },
                  },
                ]
              : item.id === 'FAH-24'
                ? [{ type: 'start_blocked', created_at: ago(480) }]
                : [],
        };
      }
      return undefined;
    }
    if (method === 'PATCH' && p === 'automation' && typeof data.paused === 'boolean') {
      automation.paused = data.paused;
      return automation;
    }
    if (method === 'POST' && group === 'practice' && resource === 'toggle' && supported.has(id)) {
      if (connections.has(id)) connections.delete(id);
      else connections.add(id);
      return { linked: connections.has(id) };
    }
    if (
      method === 'POST' &&
      p === 'projects' &&
      typeof data.name === 'string' &&
      data.name.trim() &&
      typeof data.slug === 'string' &&
      /^[a-z][a-z0-9-]*$/.test(data.slug) &&
      !projects.some((row) => row.slug === data.slug)
    ) {
      const added = {
        name: data.name.trim(),
        slug: data.slug,
        id: String(projects.length),
        defaults: {},
      };
      projects.push(added);
      repos.set(added.id, []);
      return { project: added };
    }
    if (
      method === 'DELETE' &&
      group === 'projects' &&
      project &&
      resource === 'repos' &&
      repos.get(project.id)?.some((repo) => repo.id === action)
    ) {
      repos.set(project.id, []);
      for (const card of cards)
        if (card.project_id === project.id && card.blocked) card.missingRepo = true;
      return null;
    }
    if (method === 'POST' && group === 'projects' && project) {
      if (
        resource === 'cards' &&
        typeof data.title === 'string' &&
        data.title.trim() &&
        data.column_id === 'backlog'
      ) {
        const ref = project.slug.slice(0, 3).toUpperCase() + '-' + nextNumber++;
        const draft = createCard(
          ref,
          project.id,
          data.title,
          typeof data.body === 'string' ? data.body : '',
          'backlog',
          ago(0),
        );
        draft.agent_config = {};
        cards.unshift(draft);
        return { card: draft };
      }
      if (
        resource === 'repos' &&
        data.provider === 'github' &&
        data.name === project.slug + '-web' &&
        connections.has('github')
      ) {
        const repo = repository(project.slug);
        repos.set(project.id, [repo]);
        for (const c of cards) if (c.project_id === project.id) c.missingRepo = false;
        return { repo };
      }
    }
    if (group === 'cards' && item) {
      if (method === 'PATCH' && !resource && typeof data.body === 'string' && data.body.trim()) {
        Object.assign(item, { body: data.body, missingBody: false });
        return { card: item };
      }
      if (
        method === 'PATCH' &&
        resource === 'agent-config' &&
        record(data.runner_selector).runner_id === runner.id
      ) {
        Object.assign(item, {
          agent_config: { runner_selector: { runner_id: runner.id } },
          missingRunner: false,
        });
        return { card: item };
      }
      if (
        method === 'POST' &&
        resource === 'runs' &&
        !automation.paused &&
        item.body &&
        repos.get(item.project_id)?.length &&
        item.agent_config.runner_selector &&
        !item.missingRepo &&
        !item.missingRunner &&
        !item.status &&
        item.role === 'backlog'
      ) {
        const run = resume(item, 'running');
        run.result = { summary: 'Codex bearbeitet die Suche.' };
        return { run: { ...run, status: 'queued' } };
      }
      if (
        method === 'POST' &&
        resource === 'pull-request' &&
        action === 'accept' &&
        item.role === 'review' &&
        data.sha === review.sha &&
        data.url === review.url &&
        data.base === review.base &&
        data.checks === review.checks
      ) {
        Object.assign(item, { accepted: true, role: 'done' });
        return { card: item };
      }
    }
    const run = runs.find((r) => r.id === id);
    if (group === 'runs' && method === 'POST' && run) {
      const card = cards.find((c) => c.id === run.card_id)!;
      if (
        resource === 'input' &&
        run.status === 'needs_input' &&
        typeof data.text === 'string' &&
        data.text.trim()
      ) {
        run.status = 'succeeded';
        comments.get(card.id)?.push(comment('answer', 'answer', 'user:practice', data.text));
        resume(card, 'preparing');
        return { run };
      }
      if (
        resource === 'rework' &&
        card.role === 'review' &&
        typeof data.feedback === 'string' &&
        data.feedback.trim()
      ) {
        comments.set(card.id, [comment('rework', 'comment', 'user:practice', data.feedback)]);
        return { run: resume(card, 'queued') };
      }
    }
    return undefined;
  };
}
export const request = createPracticeWorkspace();
