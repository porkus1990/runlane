/** Demo workspace for development and manual testing. No user: the owner is created at first start. */
import { generateKeyBetween } from 'fractional-indexing';
import { DEFAULT_COLUMNS, DEFAULT_SETTINGS } from '@werkbank/shared';
import type { DatabaseHandle } from './database.ts';
import { createRepositories } from './repositories/index.ts';

/** Returns `false` if the demo project already exists. */
export function seedDemo(db: DatabaseHandle): boolean {
  return db.transaction((tx) => {
    const repos = createRepositories(tx);
    if (repos.projects.findBySlug('demo')) return false;

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS))
      repos.settings.setValue(key, value);

    const project = repos.projects.create({
      slug: 'demo',
      name: 'Demo-Projekt',
      description: 'Beispielboard zum Ausprobieren.',
      sort: generateKeyBetween(null, null),
    });

    let sort: string | null = null;
    const columns = DEFAULT_COLUMNS.map((column) => {
      sort = generateKeyBetween(sort, null);
      return repos.columns.create({ ...column, project_id: project.id, sort });
    });
    const column = (index: number) => columns[index]!.id;

    const idea = repos.cards.create({
      project_id: project.id,
      column_id: column(0),
      title: 'Dunkles Design prüfen',
      kind: 'research',
      priority: 'niedrig',
    });
    repos.cards.create({
      project_id: project.id,
      column_id: column(1),
      title: 'Funktion „Begrüßung“ mit Test hinzufügen',
      body: 'Eine Funktion, die einen Namen begrüßt.',
      acceptance: '- Test ist grün',
      labels: ['demo'],
    });
    repos.cards.create({
      project_id: project.id,
      column_id: column(1),
      title: 'Termin für die Abnahme anlegen',
      kind: 'action',
    });
    repos.cardComments.create({ card_id: idea.id, author: 'system', body: 'Demo-Kommentar' });
    return true;
  });
}
