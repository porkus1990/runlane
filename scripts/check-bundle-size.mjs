// Checks the start package of the web app (entry plus everything `index.html` preloads). Run after
// `pnpm build`. The budget is the measured gzip size plus about 10 percent; raise it deliberately,
// with a reason.
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = Number(process.env.RUNLANE_BUNDLE_BUDGET_BYTES ?? 0) || 178000;
const kb = (n) => (n / 1024).toFixed(1);

// The start package (entry plus everything `index.html` preloads) carries no artwork and no
// catalog: only the chosen language is loaded, by the app itself.
const dist = new URL('../apps/web/dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
const startup = [...new Set(html.match(/\/assets\/[^"]+\.js/g))].map((path) => ({
  path,
  code: readFileSync(new URL('.' + path, dist), 'utf8'),
}));
const total = startup.reduce((sum, file) => sum + gzipSync(file.code).length, 0);
console.log(
  `Start package: ${startup.length} files, ${kb(total)} kB gzip (budget ${kb(BUDGET_BYTES)} kB)`,
);
if (total > BUDGET_BYTES) {
  console.error('Bundle size budget exceeded.');
  process.exit(1);
}
const unwanted = [
  ['embedded artwork', /<svg viewBox=\\?"0 0 760 170/],
  ['German catalog', /Aktion bestätigen/],
  ['English catalog', /Confirm action/],
].filter(([, pattern]) => startup.some((file) => pattern.test(file.code)));
if (unwanted.length) {
  console.error('Not part of the start package: ' + unwanted.map(([name]) => name).join(', '));
  process.exit(1);
}
