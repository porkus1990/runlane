/** Package all approved cases, including mismatches and missing pairs, as one offline HTML file. */
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [catalogueDir, output, ...reports] = process.argv.slice(2);
if (!catalogueDir || !output || !reports.length)
  throw new Error(
    'Usage: node scripts/report-states.mjs CATALOGUE_DIR OUTPUT.html COMPARISON_DIR [RETEST_DIR ...]',
  );
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const template = readFileSync(new URL('./state-viewer.html', import.meta.url), 'utf8');
const inventory = json(join(catalogueDir, 'states.json'));
const captures = new Map();
const modes = new Set();
const keyOf = (row) => row.name + '-' + row.width;
for (const folder of reports) {
  const environment = join(folder, 'states-environment.json');
  modes.add(existsSync(environment) ? (json(environment).mode ?? 'live') : 'live');
  assert.equal(modes.size, 1, 'Keep practice and live API comparisons separate.');
  const report = json(join(folder, 'states-measurements.json'));
  for (const record of [...report.compared, ...report.open])
    captures.set(keyOf(record), { folder, record });
}

function png(dir, name, optional = false) {
  if (!dir) return undefined;
  assert.equal(name, name.split(/[\\/]/).at(-1));
  const file = resolve(dir, name);
  try {
    const bytes = readFileSync(file);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    return bytes.toString('base64');
  } catch (error) {
    if (optional && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

const labels = {
  home: 'Startseite',
  inbox: 'Braucht dich',
  board: 'Board',
  agents: 'Agenten',
  apps: 'Integrationen',
  fix: 'Blockierter Auftrag',
  question: 'Rückfrage',
  review: 'Ergebnis prüfen',
  job0: 'Lauf 1',
  job1: 'Lauf 2',
  d1: 'Auftrag 1',
  d2: 'Auftrag 2',
  d3: 'Auftrag 3',
  d4: 'Auftrag 4',
  settings: 'Einstellungen',
  search: 'Suche',
  new: 'Neuer Auftrag',
  collapse: 'Seitenleiste eingeklappt',
  'search-filtered': 'Suchergebnisse',
  'draft-created': 'Entwurf gespeichert',
  paused: 'Automatik pausiert',
  resumed: 'Automatik fortgesetzt',
  'edit-0': 'Beschreibung bearbeiten',
  'ready-1': 'Beschreibung hinterlegt',
  'edit-1': 'Repository bearbeiten',
  'ready-2': 'Repository hinterlegt',
  'edit-2': 'Runner bearbeiten',
  'ready-3': 'Runner hinterlegt',
  started: 'Gestartet',
  'start-paused': 'Start bei Pause',
  yes: 'Antwort Ja',
  'yes-sent': 'Ja gesendet',
  no: 'Antwort Nein',
  'no-sent': 'Nein gesendet',
  'answer-empty': 'Antwort fehlt',
  before: 'Vorher',
  diff: 'Änderungen',
  accept: 'Abnahme',
  'accept-confirmed': 'Abnahme bestätigt',
  revise: 'Nachbesserung',
  'revise-confirmed': 'Nachbesserung bestätigt',
  'project-0': 'Projekt Fahrplan',
  'project-1': 'Projekt Radatlas',
  'project-2': 'Projekt Studio',
  'filter-0': 'Filter 1',
  'filter-1': 'Filter 2',
  'filter-2': 'Filter 3',
  'filter-3': 'Filter 4',
  'filter-4': 'Filter 5',
  'service-github': 'GitHub · Verbindung',
  'toggle-github': 'GitHub · geändert',
  'service-gmail': 'Gmail · Verbindung',
  'toggle-gmail': 'Gmail · geändert',
  'service-googlecalendar': 'Google Kalender · Verbindung',
  'toggle-googlecalendar': 'Google Kalender · geändert',
  'service-linear': 'Linear · Verbindung',
  'toggle-linear': 'Linear · geändert',
  'service-sentry': 'Sentry · Verbindung',
  'toggle-sentry': 'Sentry · geändert',
  'service-n8n': 'n8n · Verbindung',
  'toggle-n8n': 'n8n · geändert',
  'service-googledrive': 'Google Drive · Verbindung',
  'toggle-googledrive': 'Google Drive · geändert',
  'service-notion': 'Notion · Verbindung',
  'toggle-notion': 'Notion · geändert',
  'service-jira': 'Jira · Verbindung',
  'toggle-jira': 'Jira · geändert',
  menu: 'Mobiles Menü',
};
const rows = inventory.reference.map((entry) => {
  const key = keyOf(entry);
  const { record, folder } = captures.get(key) ?? {};
  const status = record?.status ?? 'uncompared';
  const measured = status !== 'uncompared';
  const referenceImage = png(catalogueDir, entry.file);
  if (measured) {
    // A retest must compare against the very same reference shown in the gallery.
    assert.ok(
      referenceImage === png(folder, 'expected-' + key + '.png'),
      'Reference mismatch for ' + key,
    );
    assert.equal(record.height, entry.height);
    assert.equal(record.status, record.different ? 'different' : 'identical');
  }
  return {
    key,
    width: entry.width,
    label: labels[entry.name] ?? entry.name,
    status,
    different: record?.different,
    reason: stripVTControlCharacters(record?.reason ?? '').slice(0, 300),
    ref: referenceImage,
    app: measured ? png(folder, 'real-' + key + '.png') : undefined,
    diff: measured ? png(folder, 'diff-' + key + '.png') : undefined,
    attempt: measured ? undefined : png(folder, 'attempt-' + key + '.png', true),
  };
});
const placeholder = /<script type="application\/json" id="evidence">\s*\[\]\s*<\/script>/;
assert.ok(placeholder.test(template));
const content = JSON.stringify(rows).replaceAll('<', '\\u003c');
writeFileSync(
  output,
  template
    .replace(
      'Solo und Team · Bildvergleich',
      modes.has('practice')
        ? 'Übungsbereich · Lokale Beispieldaten'
        : 'Kontofunktionen · Lokale API-Testdaten',
    )
    .replace(
      placeholder,
      () => '<script type="application/json" id="evidence">' + content + '</script>',
    ),
);
console.log(
  JSON.stringify({
    total: rows.length,
    identical: rows.filter((r) => r.status === 'identical').length,
    open: rows.filter((r) => r.status === 'uncompared').length,
  }),
);
