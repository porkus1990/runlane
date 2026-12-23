// Fails when a production dependency has a license outside the allow list (HO-6).
// Source: `pnpm -r list --prod --depth Infinity --json` plus each package's package.json (no extra dependency).
// Run after `pnpm install`. Exceptions live in scripts/license-exceptions.json and need a reason.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ALLOWED = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
  'Python-2.0',
  // MIT-0 is MIT without the attribution requirement.
  'MIT-0',
]);
// Allowed only for packages listed in the exceptions file, with a reason.
export const EXCEPTION_ONLY = new Set(['MPL-2.0']);
const FORBIDDEN = /^(A?L?GPL|SSPL|BUSL|CC-BY-NC|Commons-Clause)/i;

/** Evaluate a (simple) SPDX expression: OR = any branch ok, AND = all branches ok. */
export function evaluate(expression, isOk) {
  const tokens = expression.replace(/[()]/g, ' ').trim().split(/\s+/);
  const orGroups = [[]];
  for (const t of tokens) {
    if (t.toUpperCase() === 'OR') orGroups.push([]);
    else if (t.toUpperCase() !== 'AND') orGroups.at(-1).push(t);
  }
  return orGroups.some((group) => group.length > 0 && group.every(isOk));
}

export function licenseOf(pkg) {
  const l = pkg.license ?? pkg.licenses;
  if (typeof l === 'string') return l;
  if (l && typeof l === 'object' && !Array.isArray(l)) return l.type ?? 'UNKNOWN';
  if (Array.isArray(l) && l.length > 0)
    return l.map((x) => (typeof x === 'string' ? x : (x.type ?? 'UNKNOWN'))).join(' OR ');
  return 'UNKNOWN';
}

/** Returns the list of problems for a set of {name, version, license}. */
export function check(packages, exceptions) {
  const problems = [];
  for (const p of packages) {
    const exc = exceptions[p.name] ?? exceptions[`${p.name}@${p.version}`];
    if (exc) {
      if (!exc.reason || exc.reason.trim().length < 10)
        problems.push(`${p.name}: exception without a reason`);
      continue;
    }
    const ok = evaluate(p.license, (id) => ALLOWED.has(id) && !FORBIDDEN.test(id));
    if (!ok) problems.push(`${p.name}@${p.version}: license "${p.license}" is not allowed`);
  }
  return problems;
}

function collect(nodes, seen, root) {
  for (const [name, node] of Object.entries(nodes ?? {})) {
    if (!node.path || node.path === root || !node.path.includes('node_modules')) {
      collect(node.dependencies, seen, root);
      continue;
    }
    const key = `${name}@${node.version}`;
    if (!seen.has(key)) {
      seen.set(key, { name, version: node.version, path: node.path });
      collect(node.dependencies, seen, root);
    }
  }
}

function main() {
  const root = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
  const exceptions = JSON.parse(
    readFileSync(join(root, 'scripts/license-exceptions.json'), 'utf8'),
  ).exceptions;
  const out = execFileSync('pnpm', ['-r', 'list', '--prod', '--depth', 'Infinity', '--json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  const seen = new Map();
  for (const ws of JSON.parse(out)) collect(ws.dependencies, seen, root);
  // Optional platform packages for other systems are listed but not installed; skip them.
  const packages = [...seen.values()]
    .filter((p) => existsSync(join(p.path, 'package.json')))
    .map((p) => ({
      ...p,
      license: licenseOf(JSON.parse(readFileSync(join(p.path, 'package.json'), 'utf8'))),
    }));
  const counts = {};
  for (const p of packages) counts[p.license] = (counts[p.license] ?? 0) + 1;
  console.log(`Checked ${packages.length} production packages.`, counts);
  const problems = check(packages, exceptions);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  // Exceptions that no longer match a package are stale.
  const names = new Set(packages.flatMap((p) => [p.name, `${p.name}@${p.version}`]));
  const stale = Object.keys(exceptions).filter((k) => !names.has(k));
  if (stale.length > 0) {
    // A warning, not an error: platform-specific optional packages are only installed on their platform.
    console.warn(
      `Unused license exceptions (remove them if the package is gone): ${stale.join(', ')}`,
    );
  }
}

function selfTest() {
  const pkg = (name, license) => ({ name, version: '1.0.0', license });
  const exc = { ok: { reason: 'documented reason here' }, bad: { reason: '' } };
  const run = (...p) => check(p, exc).length;
  const cases = [
    [run(pkg('a', 'MIT')), 0],
    [run(pkg('a', '(MIT OR GPL-3.0)')), 0],
    [run(pkg('a', '(MIT AND GPL-3.0)')), 1],
    [run(pkg('a', 'GPL-3.0-only')), 1],
    [run(pkg('a', 'AGPL-3.0-or-later')), 1],
    [run(pkg('a', 'LGPL-2.1')), 1],
    [run(pkg('a', 'MPL-2.0')), 1],
    [run(pkg('a', 'UNKNOWN')), 1],
    [run(pkg('ok', 'MPL-2.0')), 0],
    [run(pkg('bad', 'MPL-2.0')), 1],
  ];
  const failed = cases.filter(([got, want]) => got !== want);
  if (failed.length > 0) {
    console.error('check-licenses self-test failed', failed);
    process.exit(1);
  }
  console.log('check-licenses self-test passed.');
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) main();
