// Static guard for .github/workflows (HO-6): every external action pinned to a full commit SHA,
// explicit top-level permissions, no pull_request_target, no secrets in pull_request jobs.
// No YAML dependency: the rules are line based on purpose. Run: node scripts/check-workflows.mjs [--self-test]
import { readdirSync, readFileSync } from 'node:fs';

export function lint(name, text) {
  const problems = [];
  if (!/^permissions:/m.test(text)) problems.push(`${name}: no top-level permissions block`);
  if (/^\s*pull_request_target\s*:/m.test(text) || /\[[^\]]*pull_request_target[^\]]*\]/.test(text))
    problems.push(`${name}: pull_request_target is not allowed`);
  if (/^\s*pull_request\s*:/m.test(text) && /\$\{\{\s*secrets\./.test(text))
    problems.push(`${name}: secrets in a workflow that runs on pull_request`);
  // Write access to the repository, packages or the OIDC token must never be reachable from a pull request.
  if (
    /^\s*pull_request\s*:/m.test(text) &&
    /^\s*(contents|packages|id-token|attestations)\s*:\s*write\s*$/m.test(text)
  )
    problems.push(
      `${name}: write permission (contents/packages/id-token/attestations) in a workflow that runs on pull_request`,
    );
  // The release workflow (HO-7) is tag-only: no other trigger may be added by accident.
  if (name === 'release.yml') {
    const on = text.match(/^on:\n((?:[ \t]+.*\n|\n)*)/m)?.[1] ?? '';
    const triggers = [...on.matchAll(/^ {2}([a-z_]+):/gm)].map((m) => m[1]);
    if (
      triggers.length !== 1 ||
      triggers[0] !== 'push' ||
      !/^\s+tags:/m.test(on) ||
      /^\s+branches/m.test(on)
    )
      problems.push(`${name}: must be triggered only by push of tags`);
  }
  text.split('\n').forEach((line, i) => {
    const m = line.match(/^\s*-?\s*uses:\s*(\S+)/);
    if (!m) return;
    const ref = m[1];
    if (ref.startsWith('./')) return;
    if (!/@[0-9a-f]{40}$/.test(ref))
      problems.push(`${name}:${i + 1}: action not pinned to a commit SHA: ${ref}`);
  });
  return problems;
}

function selfTest() {
  const ok =
    'permissions:\n  contents: read\njobs:\n  a:\n    steps:\n      - uses: x/y@' +
    'a'.repeat(40) +
    ' # v1\n';
  const cases = [
    [lint('ok', ok).length, 0],
    [lint('t', ok.replace('a'.repeat(40), 'v4')).length, 1],
    [lint('p', 'jobs: {}\n').length, 1],
    [lint('prt', ok + 'on:\n  pull_request_target:\n').length, 1],
    [lint('s', ok + 'on:\n  pull_request:\n    x: ${{ secrets.A }}\n').length, 1],
    [lint('l', ok + '      - uses: ./.github/actions/x\n').length, 0],
    [
      lint('w', ok + 'on:\n  pull_request:\njobs2:\n    permissions:\n      packages: write\n')
        .length,
      1,
    ],
    [
      lint('w', ok + 'on:\n  workflow_dispatch:\njobs2:\n    permissions:\n      packages: write\n')
        .length,
      0,
    ],
    [lint('release.yml', ok + 'on:\n  push:\n    tags:\n      - v*\n').length, 0],
    [
      lint('release.yml', ok + 'on:\n  push:\n    tags:\n      - v*\n  workflow_dispatch:\n')
        .length,
      1,
    ],
    [lint('release.yml', ok + 'on:\n  push:\n    branches: [main]\n').length, 1],
  ];
  const bad = cases.filter(([a, b]) => a !== b);
  if (bad.length) {
    console.error('check-workflows self-test failed', bad);
    process.exit(1);
  }
  console.log('check-workflows self-test passed.');
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const dir = new URL('../.github/workflows/', import.meta.url);
  const problems = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((f) => lint(f, readFileSync(new URL(f, dir), 'utf8')));
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('Workflows OK.');
}
