/** Check layout and interaction invariants independently of full bitmap equality.
 * Usage: node scripts/check-live-states.mjs RUN [RETEST ...] > live.csv
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rows = new Map();
const unresolved = new Set();
let environment;
const keyOf = (row) => row.name + '-' + row.width;
for (const dir of process.argv.slice(2)) {
  const read = (file) => JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
  const env = read('states-environment.json');
  assert.equal(env.mode, 'live', dir);
  assert.equal(env.browser, env.referenceBrowser);
  assert.deepEqual(env.args, env.referenceArgs);
  if (environment) assert.deepEqual(env, environment, 'Use the same build and browser for retests');
  environment = env;
  const report = read('states-measurements.json');
  assert.equal(report.remaining, 0, dir);
  assert.deepEqual(report.errors, [], dir);
  const keys = [...report.open, ...report.compared].map(keyOf);
  assert.equal(new Set(keys).size, report.total, 'Incomplete or repeated case in ' + dir);
  for (const record of report.open) {
    unresolved.add(keyOf(record));
    rows.delete(keyOf(record));
  }
  for (const record of report.compared) {
    unresolved.delete(keyOf(record));
    rows.set(keyOf(record), record);
  }
}
assert.deepEqual([...unresolved], [], 'Repeat every open case before checking layout');

const baseline = readFileSync(
  new URL('../docs/reference/ausbau-states.csv', import.meta.url),
  'utf8',
)
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(';'))
  .filter((row) => Number(row[4]) > 0);
assert.equal(baseline.length, 38);
assert.equal(new Set(baseline.map(([id]) => id)).size, 38);
// The operator-scoped Sentry flow adds two text inputs and one project selector.
// Historical captures can be checked explicitly without changing the new contract.
const legacySentry = process.env.RUNLANE_HISTORICAL_SENTRY === '1';
const inputs = {
  linear: 2,
  sentry: legacySentry ? 2 : 5,
  n8n: 3,
  googledrive: 2,
  notion: 2,
  jira: 4,
};
const output = [
  'Zustand;Ansicht;Breite in CSS-Pixeln;Pixel vorher;Pixel aktuell;Breite Vorlage;Breite App;Höhe Vorlage;Höhe App;Neue Eingabefelder;Geprüfte Schreibzugriffe mit API-Testdaten',
];
for (const [id, label, viewport, , previous] of baseline) {
  const row = rows.get(id);
  assert(row, 'Missing ' + id);
  const { name, width, layout, different } = row;
  const provider = name.startsWith('service-') ? name.slice('service-'.length) : null;
  const fields = inputs[provider] ?? 0;
  if (['collapse', 'ready-1', 'search', 'search-filtered', 'diff'].includes(name)) {
    assert.equal(different, 0, id);
  } else {
    assert(layout, 'Use --layout for ' + id);
    const { actual, expected, changed } = layout;
    const projectSelect = provider === 'sentry' && !legacySentry;
    if (projectSelect) {
      assert.deepEqual(actual.shared, expected.shared, id);
      const selects = actual.controls.filter((c) => c.tag === 'SELECT');
      assert.equal(selects.length, 1, id);
      assert(
        selects[0].width > 0 &&
          selects[0].height > 0 &&
          selects[0].left >= 0 &&
          selects[0].left + selects[0].width <= actual.width,
        id,
      );
      assert.deepEqual(
        actual.controls.filter((c) => c.tag !== 'SELECT'),
        expected.controls,
        id,
      );
    } else assert.deepEqual(changed, [], id);
    assert(actual.shared.centeredX && actual.shared.noHorizontalOverflow, id);
    if (!name.endsWith('-sent') && name !== 'started') {
      assert(actual.shared.centeredY, id);
      assert.equal(actual.width, expected.width, id);
    }
    assert.equal(actual.inputs - expected.inputs + Number(projectSelect), fields, id);
    if (fields) assert(actual.height > expected.height, id);
    else assert.equal(actual.height, expected.height, id);
  }
  // The comparison script validates the request contract and the visible postcondition.
  const followUp = provider
    ? 'toggle-' + provider
    : ['accept', 'revise'].includes(name)
      ? name + '-confirmed'
      : name === 'edit-1'
        ? 'started'
        : name;
  const action = rows.get(followUp + '-' + width);
  assert(action, 'Missing action result ' + followUp + '-' + width);
  if (followUp !== name || name === 'started' || name.endsWith('-sent')) {
    assert(action.mutations.length > 0, 'No API mutation for ' + id);
  }
  output.push(
    [
      id,
      label,
      viewport,
      previous,
      different,
      layout?.expected.width,
      layout?.actual.width,
      layout?.expected.height,
      layout?.actual.height,
      fields,
      action.mutations.map(({ method, path }) => method + ' /api/' + path).join(' | '),
    ].join(';'),
  );
}
console.log(output.join('\n'));
