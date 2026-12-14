import { readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const siteRoot = join(projectRoot, 'site/alpha');
const helpRoot = join(projectRoot, 'apps/web/src/help');
const htmlPages = ['index.html', 'en.html', 'transcript.de.html', 'transcript.en.html'];
const publicDocs = [
  'PLUGINS.md',
  'alpha-status.md',
  'betrieb.md',
  'cloud.md',
  'fehlerhilfe.md',
  'sicherheit.md',
  'upgrade.md',
];
const routePages = new Set([
  'agents',
  'approvals',
  'demo',
  'help',
  'import',
  'login',
  'plugins',
  'projects',
  'runs',
  'settings',
  'setup',
  'system',
  'welcome',
]);
const external = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

function withoutCodeBlocks(source) {
  return source.replace(/^```[\s\S]*?^```\s*$/gm, '');
}

function slugHeading(heading) {
  return heading
    .toLowerCase()
    .trim()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

function markdownAnchors(source) {
  const anchors = new Set();
  const counts = new Map();
  for (const match of withoutCodeBlocks(source).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const explicit = match[1].match(/\s*\{#([\w-]+)\}\s*$/)?.[1];
    const base = explicit ?? slugHeading(match[1]);
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    anchors.add(count ? `${base}-${count}` : base);
  }
  return anchors;
}

function htmlAnchors(source) {
  return new Set([...source.matchAll(/(?:id|name)="([^"]+)"/gi)].map(([, id]) => id));
}

function routeTarget(target, helpIds) {
  const [path, fragment] = target.split('#');
  if (!path.startsWith('/')) return null;
  const [, page = '', id] = path.split('/');
  if (page === 'help') {
    if (!id || !helpIds.has(id)) return `${target} (unknown help topic)`;
    return fragment ? `${target} (route fragments are not stable)` : null;
  }
  if (!routePages.has(page)) return `${target} (unknown app route)`;
  return fragment ? `${target} (route fragments are not stable)` : null;
}

async function checkTarget(file, href) {
  const [path, fragment] = href.split('#');
  const target = resolve(dirname(file), path || file);
  const name = relative(projectRoot, file);
  try {
    const source = await readFile(target, 'utf8');
    if (!fragment) return null;
    const anchors = target.endsWith('.html') ? htmlAnchors(source) : markdownAnchors(source);
    if (!anchors.has(decodeURIComponent(fragment))) return `${name}: ${href} (missing anchor)`;
  } catch {
    return `${name}: ${href} (missing file)`;
  }
  return null;
}

function assetTargets(source) {
  return [...source.matchAll(/\s(href|src|srcset|poster)="([^"]+)"/gi)].flatMap(
    ([, name, target]) =>
      name.toLowerCase() === 'srcset'
        ? target.split(',').map((item) => item.trim().split(/\s+/)[0])
        : [target],
  );
}

async function checkFile(file, helpIds) {
  const source = await readFile(file, 'utf8');
  const clean = file.endsWith('.md') ? withoutCodeBlocks(source) : source;
  const targets = assetTargets(clean);
  if (file.endsWith('.md')) {
    for (const [, angle, plain] of clean.matchAll(
      /\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\)/g,
    )) {
      targets.push(angle ?? plain ?? '');
    }
  }
  const errors = [];
  for (const target of new Set(targets)) {
    if (!target || external.test(target)) continue;
    const error = target.startsWith('/')
      ? routeTarget(target, helpIds)
      : await checkTarget(file, target);
    if (error) errors.push(error);
  }
  return errors;
}

async function check() {
  const languageFiles = await Promise.all(
    ['de', 'en'].map((language) => readdir(join(helpRoot, language))),
  );
  const helpIds = languageFiles.map((files) =>
    files.map((file) => file.replace(/^\d+-/, '').replace(/\.md$/, '')).sort(),
  );
  if (JSON.stringify(helpIds[0]) !== JSON.stringify(helpIds[1]))
    throw new Error('DE and EN help IDs differ');
  const markdownFiles = [
    'README.md',
    'README.en.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'CHANGELOG.md',
  ].map((file) => join(projectRoot, file));
  markdownFiles.push(...publicDocs.map((file) => join(projectRoot, 'docs', file)));
  for (const dir of ['en', 'api']) {
    const path = join(projectRoot, 'docs', dir);
    markdownFiles.push(
      ...(await readdir(path))
        .filter((file) => file.endsWith('.md'))
        .map((file) => join(path, file)),
    );
  }
  for (const [index, language] of ['de', 'en'].entries()) {
    markdownFiles.push(...languageFiles[index].map((file) => join(helpRoot, language, file)));
  }
  const files = [...markdownFiles, ...htmlPages.map((file) => join(siteRoot, file))];
  const errors = (
    await Promise.all(files.map((file) => checkFile(file, new Set(helpIds[0]))))
  ).flat();
  if (errors.length) throw new Error(`broken offline links:\n${errors.join('\n')}`);
  console.log(
    `links: ${htmlPages.length} HTML pages and ${markdownFiles.length} Markdown files checked`,
  );
}

function selfTest() {
  const source = '# One\n\n[ok](#one)\n\n```md\n[ignored](missing.md)\n```';
  if (!markdownAnchors(source).has('one')) throw new Error('self-test: heading anchor');
  if (withoutCodeBlocks(source).includes('ignored'))
    throw new Error('self-test: code block exclusion');
  if (routeTarget('/help/runner', new Set(['runner']))) throw new Error('self-test: help route');
  if (!routeTarget('/help/Runner', new Set(['runner'])))
    throw new Error('self-test: case-sensitive help route');
  if (
    assetTargets(
      '<source srcset="one.png 1x, two.png 2x"><video data-src="optional.webm">',
    ).join() !== 'one.png,two.png'
  )
    throw new Error('self-test: asset paths');
  console.log('links: self-test passed');
}

if (process.argv.includes('--self-test')) selfTest();
await check();
