// Compares several Vitest JSON reports (same suite, shuffled order) and lists unstable tests (HO-6).
// Usage: node scripts/flaky-report.mjs <report.json>... [--out summary.md]
// Exit code 1 when any test failed in at least one run (flaky or consistently failing).
import { readFileSync, writeFileSync } from 'node:fs';

export function analyse(reports) {
  const outcomes = new Map();
  for (const report of reports) {
    for (const file of report.testResults ?? []) {
      for (const t of file.assertionResults ?? []) {
        const key = `${file.name.replace(/^.*\/(apps|packages|plugins)\//, '$1/')} > ${t.fullName}`;
        const list = outcomes.get(key) ?? [];
        list.push(t.status);
        outcomes.set(key, list);
      }
    }
  }
  const flaky = [];
  const failing = [];
  for (const [name, list] of outcomes) {
    const failed = list.filter((s) => s === 'failed').length;
    if (failed === 0) continue;
    (failed === list.length ? failing : flaky).push({ name, runs: list.length, failed });
  }
  return { total: outcomes.size, flaky, failing };
}

export function render({ total, flaky, failing }, runs) {
  const lines = [
    `# Nightly test stability`,
    '',
    `${total} tests, ${runs} runs in random order.`,
    '',
  ];
  const section = (title, items) => {
    lines.push(`## ${title} (${items.length})`, '');
    for (const i of items) lines.push(`- ${i.name} (failed ${i.failed} of ${i.runs})`);
    if (items.length === 0) lines.push('None.');
    lines.push('');
  };
  section('Unstable (passed in some runs, failed in others)', flaky);
  section('Failing in every run', failing);
  return lines.join('\n');
}

function selfTest() {
  const mk = (status) => ({
    testResults: [
      {
        name: '/x/apps/a/src/a.test.ts',
        assertionResults: [
          { fullName: 'ok', status: 'passed' },
          { fullName: 'maybe', status },
          { fullName: 'broken', status: 'failed' },
        ],
      },
    ],
  });
  const r = analyse([mk('passed'), mk('failed'), mk('passed')]);
  const good =
    r.total === 3 &&
    r.flaky.length === 1 &&
    r.flaky[0].failed === 1 &&
    r.failing.length === 1 &&
    r.failing[0].name === 'apps/a/src/a.test.ts > broken' &&
    analyse([{ testResults: [] }]).total === 0;
  if (!good) {
    console.error('flaky-report self-test failed', r);
    process.exit(1);
  }
  console.log('flaky-report self-test passed.');
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const args = process.argv.slice(2);
  const outIndex = args.indexOf('--out');
  const out = outIndex >= 0 ? args.splice(outIndex, 2)[1] : undefined;
  if (args.length === 0) {
    console.error('No report files given.');
    process.exit(2);
  }
  const result = analyse(args.map((f) => JSON.parse(readFileSync(f, 'utf8'))));
  const text = render(result, args.length);
  console.log(text);
  if (out) writeFileSync(out, text + '\n');
  if (result.flaky.length + result.failing.length > 0) process.exit(1);
}
