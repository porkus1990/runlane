// Release preflight (HO-7). Local and in CI (.github/workflows/release.yml) the same checks run:
// version syntax, tag == v<version>, package.json version, CHANGELOG section for exactly this version,
// forward-only database migrations (also against the previous release tag), unchanged lockfile,
// clean working tree, no secrets in tracked files or in the runner bundle.
// Usage: node scripts/release-check.mjs <version> [--tag vX.Y.Z] [--base <git-ref>] [--skip-install]
//          [--notes-out <file>] [--repo owner/name] [--published true|false]
//          [--server-image <ref>] [--worker-image <ref>]
//        node scripts/release-check.mjs --self-test
// Nothing here talks to a network, a registry or GitHub; it only reads the repository and runs `pnpm install`.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/;
const DRIZZLE_DIR = 'packages/db/drizzle';
const RUNNER_BUNDLE = 'apps/runner/dist/runlane-runner.mjs';

// Patterns that must never appear in tracked files or the shipped runner bundle.
const SECRET_PATTERNS = [
  ['private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{50,}\b/],
  ['AWS access key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
];

export const isVersion = (v) => typeof v === 'string' && SEMVER.test(v);
export const isPrerelease = (v) => isVersion(v) && v.includes('-');

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Returns { date, body } of the CHANGELOG section for exactly this version, or throws with the reason. */
export function changelogSection(text, version) {
  const lines = text.split(/\r?\n/);
  const exact = new RegExp(`^## ${escapeRe(version)}(?: [–-] (\\d{4}-\\d{2}-\\d{2}))?\\s*$`);
  const start = lines.findIndex((l) => exact.test(l));
  if (start === -1) {
    const loose = lines.find((l) => new RegExp(`^## ${escapeRe(version)}(?:\\s|$)`).test(l));
    if (loose)
      throw new Error(
        `CHANGELOG heading "${loose}" is not final: use "## ${version}" or "## ${version} – YYYY-MM-DD"`,
      );
    throw new Error(`CHANGELOG.md has no section "## ${version}"`);
  }
  if (lines.filter((l) => exact.test(l)).length > 1)
    throw new Error(`CHANGELOG.md has several sections for ${version}`);
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end === -1) end = lines.length;
  const body = lines
    .slice(start + 1, end)
    .join('\n')
    .trim();
  if (!body) throw new Error(`CHANGELOG section for ${version} is empty`);
  const date = lines[start].match(exact)[1] ?? null;
  return { date, body };
}

export function checkTag(tag, version) {
  if (tag !== `v${version}`)
    throw new Error(`tag "${tag}" does not match package version (expected v${version})`);
}

/** journal: parsed _journal.json; sqlFiles: names in the drizzle folder; snapshots: names in meta/. */
export function checkMigrations(journal, sqlFiles, snapshots) {
  const entries = journal.entries ?? [];
  let lastWhen = -Infinity;
  entries.forEach((e, i) => {
    if (e.idx !== i)
      throw new Error(`migration journal: entry ${i} has idx ${e.idx} (gap or reordering)`);
    const prefix = String(i).padStart(4, '0');
    if (!e.tag.startsWith(`${prefix}_`))
      throw new Error(`migration journal: tag "${e.tag}" does not start with ${prefix}_`);
    if (!sqlFiles.includes(`${e.tag}.sql`))
      throw new Error(`migration ${e.tag}.sql is listed but missing`);
    if (!snapshots.includes(`${prefix}_snapshot.json`))
      throw new Error(`snapshot ${prefix}_snapshot.json is missing`);
    if (!(e.when > lastWhen))
      throw new Error(`migration journal: "when" of ${e.tag} is not increasing`);
    lastWhen = e.when;
  });
  const listed = new Set(entries.map((e) => `${e.tag}.sql`));
  const stray = sqlFiles.filter((f) => f.endsWith('.sql') && !listed.has(f));
  if (stray.length) throw new Error(`migration files not in the journal: ${stray.join(', ')}`);
  return entries.map((e) => e.tag);
}

/** Forward only: everything the previous release shipped is byte-identical, new ones are appended. */
export function checkForwardOnly(baseTags, baseHashes, tags, hashes) {
  baseTags.forEach((t, i) => {
    if (tags[i] !== t)
      throw new Error(`migration ${t} of the previous release was removed, renamed or reordered`);
    if (baseHashes[t] !== hashes[t])
      throw new Error(`migration ${t} of the previous release was modified`);
  });
  return tags.slice(baseTags.length);
}

export function scanSecrets(name, text) {
  return SECRET_PATTERNS.filter(([, re]) => re.test(text)).map(([label]) => `${name}: ${label}`);
}

/** Relative changelog links only work inside the repository; a release page needs the full address. */
export const absoluteLinks = (text, docs) =>
  text.replace(/\]\((?![a-z]+:|#|\/)([^)\s]+)\)/g, `](${docs}/$1)`);

/** Release notes for the draft: changelog section, image references, verification, upgrade and rollback. */
export function buildNotes(o) {
  const repo = o.repo ?? '<owner>/<repo>';
  const docs = `https://github.com/${repo}/blob/${o.tag}`;
  const newMig = o.newMigrations.length ? o.newMigrations.join(', ') : 'none';
  const last = o.migrations.length ? o.migrations[o.migrations.length - 1] : 'none';
  const images = o.published
    ? [
        `- Server: \`${o.serverImage}\``,
        `- Worker: \`${o.workerImage}\``,
        '',
        'Both images carry a build provenance attestation and a keyless cosign signature, see "Verify".',
      ]
    : [
        '**Dry run: nothing was published to a registry.** The images were only built and scanned in the workflow run;',
        'the repository variable `RELEASE_PUBLISH` was not `true`.',
      ];
  return [
    `# ${o.version}${o.date ? ` (${o.date})` : ''}`,
    '',
    '> Draft. Review the notes, assets and attestations, then publish manually (docs/release.md).',
    '',
    '## Changes (CHANGELOG.md)',
    '',
    absoluteLinks(o.body, docs),
    '',
    '## Images',
    '',
    ...images,
    '',
    '## Verify',
    '',
    '- `sha256sum -c SHA256SUMS` for the assets of this release.',
    `- \`gh attestation verify oci://<image>@<digest> --repo ${repo}\` for the provenance.`,
    `- Signature and the full commands: ${docs}/docs/en/release.md#verify-a-release`,
    '',
    '## Upgrade and rollback',
    '',
    `- Back up first (off-volume, together with the matching vault key), then follow ${docs}/docs/upgrade.md ([en](${docs}/docs/en/upgrade.md)).`,
    '- Update runners before the server when the upgrade notes say so.',
    '- Environment variables are named `RUNLANE_*`. The old `WERKBANK_*` names stay valid as an alias for at least two minor versions (E-01); the server warns once per old name at startup.',
    `- Database migrations in this release: latest ${last}; new since the previous release: ${newMig}. Migrations only move forward: do not start an older image on a migrated database, restore the pre-upgrade backup instead.`,
    '',
    '## Hinweise (Deutsch)',
    '',
    `Vor dem Update eine Sicherung samt Vault-Schlüssel anlegen und [docs/upgrade.md](${docs}/docs/upgrade.md) lesen. Rückweg: älteres Image nur zusammen mit der Sicherung von vor dem Update starten, nie auf einer bereits migrierten Datenbank. Neue Migrationen: ${newMig}.`,
    '',
  ].join('\n');
}

// ---- repository access -------------------------------------------------------------------------------------

const git = (args, opts = {}) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });

function previousTag(version, explicit) {
  if (explicit) return explicit;
  const out = git([
    '-c',
    'versionsort.suffix=-',
    'tag',
    '--list',
    'v*.*.*',
    '--merged',
    'HEAD',
    '--sort=-v:refname',
  ]);
  return out.split('\n').find((t) => t && t !== `v${version}`) ?? null;
}

const sha = (text) => createHash('sha256').update(text).digest('hex');

function migrationsAt(ref) {
  const show = (p) => git(['show', `${ref}:${p}`]);
  const journal = JSON.parse(show(`${DRIZZLE_DIR}/meta/_journal.json`));
  const hashes = {};
  for (const e of journal.entries) hashes[e.tag] = sha(show(`${DRIZZLE_DIR}/${e.tag}.sql`));
  return { tags: journal.entries.map((e) => e.tag), hashes };
}

function parseArgs(argv) {
  const opts = { flags: new Set(), values: {}, positional: [] };
  const withValue = [
    '--tag',
    '--base',
    '--notes-out',
    '--repo',
    '--published',
    '--server-image',
    '--worker-image',
  ];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (withValue.includes(a)) opts.values[a] = argv[++i];
    else if (a.startsWith('--')) opts.flags.add(a);
    else opts.positional.push(a);
  }
  return opts;
}

function run(argv) {
  const { flags, values, positional } = parseArgs(argv);
  const version = positional[0];
  if (!isVersion(version)) {
    console.error(
      'Usage: pnpm release:check <version>   (for example 0.1.0 or 0.2.0-alpha.1, without "v")',
    );
    return 2;
  }
  const failures = [];
  const step = (name, fn) => {
    try {
      const detail = fn();
      console.log(`ok    ${name}${detail ? `: ${detail}` : ''}`);
      return detail === undefined ? true : detail;
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
      console.log(`FAIL  ${name}: ${e.message}`);
      return undefined;
    }
  };

  step('version syntax', () => {
    assert.ok(isVersion(version));
    return version;
  });
  step('package.json version', () => {
    const v = JSON.parse(readFileSync('package.json', 'utf8')).version;
    if (v !== version) throw new Error(`package.json has ${v}, release is ${version}`);
    // The interface, the API and diagnostics show the version of the server package.
    const server = JSON.parse(readFileSync('apps/server/package.json', 'utf8')).version;
    if (server !== version)
      throw new Error(`apps/server/package.json has ${server}, release is ${version}`);
    return v;
  });
  if (values['--tag'] !== undefined)
    step('tag', () => (checkTag(values['--tag'], version), values['--tag']));
  let section = null;
  step('CHANGELOG section', () => {
    const s = changelogSection(readFileSync('CHANGELOG.md', 'utf8'), version);
    section = s;
    return s.date ? `dated ${s.date}` : 'present';
  });
  let migrations = [];
  let newMigrations = [];
  step('migrations consistent', () => {
    const journal = JSON.parse(readFileSync(`${DRIZZLE_DIR}/meta/_journal.json`, 'utf8'));
    migrations = checkMigrations(
      journal,
      readdirSync(DRIZZLE_DIR),
      readdirSync(`${DRIZZLE_DIR}/meta`),
    );
    return `${migrations.length} migrations`;
  });
  const base = (() => {
    try {
      return previousTag(version, values['--base']);
    } catch {
      return null;
    }
  })();
  if (base)
    step(`migrations forward-only against ${base}`, () => {
      const b = migrationsAt(base);
      const hashes = {};
      for (const t of migrations) hashes[t] = sha(readFileSync(`${DRIZZLE_DIR}/${t}.sql`, 'utf8'));
      newMigrations = checkForwardOnly(b.tags, b.hashes, migrations, hashes);
      return newMigrations.length ? `new: ${newMigrations.join(', ')}` : 'no new migrations';
    });
  else {
    newMigrations = migrations;
    console.log(
      'skip  migrations forward-only: no previous release tag (all migrations count as new)',
    );
  }

  step('working tree clean', () => {
    const dirty = git(['status', '--porcelain']).trim();
    if (dirty) throw new Error(`uncommitted changes:\n${dirty}`);
  });
  if (flags.has('--skip-install')) console.log('skip  lockfile unchanged (--skip-install)');
  else
    step('lockfile unchanged', () => {
      execFileSync('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], { stdio: 'pipe' });
      if (git(['diff', '--name-only', '--', 'pnpm-lock.yaml']).trim())
        throw new Error('pnpm-lock.yaml changed');
    });
  step('no secrets in tracked files', () => {
    const tracked = git(['ls-files', '-z']).split('\0').filter(Boolean);
    const envFiles = tracked.filter(
      (f) => /(^|\/)\.env(\.|$)/.test(f) && !/\.(example|sample|template)$/.test(f),
    );
    if (envFiles.length) throw new Error(`tracked environment files: ${envFiles.join(', ')}`);
    const hits = [];
    for (const f of tracked) {
      // Test fixtures use obviously fake credentials to exercise redaction.
      if (/\.test\.[cm]?[jt]sx?$/.test(f) || f.startsWith('e2e/')) continue;
      let text;
      try {
        text = readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      if (text.length > 2_000_000 || text.includes('\0')) continue;
      hits.push(...scanSecrets(f, text));
    }
    if (hits.length) throw new Error(hits.join('; '));
    return `${tracked.length} files`;
  });
  if (existsSync(RUNNER_BUNDLE))
    step('runner bundle clean', () => {
      const text = readFileSync(RUNNER_BUNDLE, 'utf8');
      const hits = scanSecrets(RUNNER_BUNDLE, text);
      if (/["'`]workspace:[*^~\d]/.test(text))
        hits.push(`${RUNNER_BUNDLE}: unresolved workspace: dependency spec`);
      if (hits.length) throw new Error(hits.join('; '));
    });
  else console.log(`skip  runner bundle clean: ${RUNNER_BUNDLE} not built (run pnpm build first)`);

  if (values['--notes-out'] && section && !failures.length) {
    const notes = buildNotes({
      version,
      tag: `v${version}`,
      date: section.date,
      body: section.body,
      repo: values['--repo'],
      published: values['--published'] === 'true',
      serverImage: values['--server-image'],
      workerImage: values['--worker-image'],
      migrations,
      newMigrations,
    });
    writeFileSync(values['--notes-out'], notes);
    console.log(`ok    release notes written to ${values['--notes-out']}`);
  }
  if (failures.length) {
    console.error(`\nRelease check failed (${failures.length}).`);
    return 1;
  }
  console.log(
    `\nRelease check passed for ${version}.${isPrerelease(version) ? ' (pre-release)' : ''}`,
  );
  return 0;
}

// ---- self test ---------------------------------------------------------------------------------------------

function selfTest() {
  for (const ok of ['0.1.0', '1.2.3', '0.1.0-alpha.2', '10.20.30-rc.1'])
    assert.ok(isVersion(ok), ok);
  for (const bad of [
    'v0.1.0',
    '1.2',
    '01.2.3',
    '0.1.0-',
    '0.1.0-alpha..1',
    'latest',
    '../1.0.0',
    '1.0.0 ',
  ])
    assert.ok(!isVersion(bad), bad);
  assert.ok(isPrerelease('0.1.0-alpha.2') && !isPrerelease('0.1.0'));
  assert.equal(
    absoluteLinks('[a](docs/x.md#y) [b](https://example.org) [c](#z)', 'https://e.org/blob/v1'),
    '[a](https://e.org/blob/v1/docs/x.md#y) [b](https://example.org) [c](#z)',
  );

  const log =
    '# Changes\n\n## 0.2.0 – 2026-12-20\n\n- New thing.\n\n## 0.1.0-alpha.2 in Vorbereitung\n\n- WIP\n\n## 0.1.0\n\n- Old.\n';
  assert.deepEqual(changelogSection(log, '0.2.0'), { date: '2026-12-20', body: '- New thing.' });
  assert.deepEqual(changelogSection(log, '0.1.0'), { date: null, body: '- Old.' });
  assert.throws(() => changelogSection(log, '0.1.0-alpha.2'), /not final/);
  assert.throws(() => changelogSection(log, '0.3.0'), /no section/);
  assert.throws(() => changelogSection(log, '0.2'), /no section/);
  assert.throws(() => changelogSection('## 1.0.0\n\n## 0.9.0\n- x\n', '1.0.0'), /empty/);
  assert.throws(() => changelogSection('## 1.0.0\n- a\n## 1.0.0\n- b\n', '1.0.0'), /several/);

  checkTag('v0.2.0', '0.2.0');
  for (const t of ['0.2.0', 'v0.2.1', 'v0.2.0-rc.1', 'refs/tags/v0.2.0'])
    assert.throws(() => checkTag(t, '0.2.0'), t);

  const journal = (n) => ({
    entries: Array.from({ length: n }, (_, i) => ({
      idx: i,
      tag: `${String(i).padStart(4, '0')}_m`,
      when: 100 + i,
    })),
  });
  const sql = (n) => Array.from({ length: n }, (_, i) => `${String(i).padStart(4, '0')}_m.sql`);
  const snaps = (n) => [
    '_journal.json',
    ...Array.from({ length: n }, (_, i) => `${String(i).padStart(4, '0')}_snapshot.json`),
  ];
  assert.deepEqual(checkMigrations(journal(3), sql(3), snaps(3)), ['0000_m', '0001_m', '0002_m']);
  assert.throws(() => checkMigrations(journal(3), sql(2), snaps(3)), /missing/);
  assert.throws(() => checkMigrations(journal(2), sql(3), snaps(2)), /not in the journal/);
  assert.throws(() => checkMigrations(journal(3), sql(3), snaps(2)), /snapshot/);
  const gap = journal(3);
  gap.entries[1].idx = 5;
  assert.throws(() => checkMigrations(gap, sql(3), snaps(3)), /gap/);
  const time = journal(3);
  time.entries[2].when = 50;
  assert.throws(() => checkMigrations(time, sql(3), snaps(3)), /increasing/);

  const h = { a: '1', b: '2' };
  assert.deepEqual(checkForwardOnly(['a', 'b'], h, ['a', 'b', 'c'], { ...h, c: '3' }), ['c']);
  assert.deepEqual(checkForwardOnly([], {}, ['a'], { a: '1' }), ['a']);
  assert.throws(() => checkForwardOnly(['a', 'b'], h, ['a'], h), /removed/);
  assert.throws(() => checkForwardOnly(['a', 'b'], h, ['b', 'a'], h), /reordered/);
  assert.throws(() => checkForwardOnly(['a', 'b'], h, ['a', 'b'], { a: '1', b: 'x' }), /modified/);

  assert.equal(scanSecrets('f', 'nothing here').length, 0);
  // Built from pieces so that this file does not trip the repository secret scan itself.
  assert.equal(scanSecrets('f', '-----BEGIN ' + 'PRIVATE KEY-----').length, 1);
  assert.equal(scanSecrets('f', 'token ghp' + '_' + 'a'.repeat(36)).length, 1);
  assert.equal(scanSecrets('f', 'AKIA' + 'A'.repeat(16)).length, 1);

  const base = {
    version: '0.2.0',
    tag: 'v0.2.0',
    date: '2026-12-20',
    body: '- New thing.',
    repo: 'o/r',
    migrations: ['0000_m', '0001_m'],
    newMigrations: ['0001_m'],
  };
  const dry = buildNotes({ ...base, published: false });
  assert.match(dry, /Dry run: nothing was published/);
  assert.match(dry, /0001_m/);
  assert.match(dry, /docs\/upgrade\.md/);
  assert.match(dry, /RUNLANE_\*/);
  assert.match(dry, /- New thing\./);
  const pub = buildNotes({
    ...base,
    published: true,
    serverImage: 'ghcr.io/o/r@sha256:aa',
    workerImage: 'ghcr.io/o/r-worker@sha256:bb',
  });
  assert.match(pub, /ghcr\.io\/o\/r@sha256:aa/);
  assert.doesNotMatch(pub, /Dry run/);

  // End to end on a throw-away repository: a clean tree passes, a dirty tree fails, a modified old migration fails.
  const dir = mkdtempSync(join(tmpdir(), 'release-check-'));
  try {
    const g = (...a) =>
      execFileSync(
        'git',
        ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a],
        { stdio: 'pipe' },
      );
    g('init', '-q');
    mkdirSync(join(dir, DRIZZLE_DIR, 'meta'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.2.0' }));
    mkdirSync(join(dir, 'apps/server'), { recursive: true });
    writeFileSync(join(dir, 'apps/server/package.json'), JSON.stringify({ version: '0.2.0' }));
    writeFileSync(join(dir, 'CHANGELOG.md'), '## 0.2.0 – 2026-12-20\n\n- x\n');
    writeFileSync(join(dir, DRIZZLE_DIR, '0000_m.sql'), 'select 1;\n');
    writeFileSync(join(dir, DRIZZLE_DIR, 'meta', '0000_snapshot.json'), '{}');
    writeFileSync(join(dir, DRIZZLE_DIR, 'meta', '_journal.json'), JSON.stringify(journal(1)));
    g('add', '-A');
    g('commit', '-q', '-m', 'init');
    g('tag', 'v0.1.0');
    const cli = (extra) =>
      execFileSync(
        process.execPath,
        [new URL(import.meta.url).pathname, '0.2.0', '--skip-install', ...extra],
        {
          cwd: dir,
          encoding: 'utf8',
          stdio: 'pipe',
        },
      );
    assert.match(cli(['--tag', 'v0.2.0']), /Release check passed/);
    assert.throws(() => cli(['--tag', 'v0.2.1']), /Command failed/);
    writeFileSync(join(dir, 'untracked.txt'), 'x');
    assert.throws(() => cli([]), /Command failed/);
    rmSync(join(dir, 'untracked.txt'));
    writeFileSync(join(dir, DRIZZLE_DIR, '0000_m.sql'), 'select 2;\n');
    g('commit', '-q', '-am', 'modify old migration');
    assert.throws(() => cli([]), /Command failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log('release-check self-test passed.');
}

if (process.argv.includes('--self-test')) selfTest();
else if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1])
  process.exit(run(process.argv.slice(2)));
