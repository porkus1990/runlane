// Fails when the gzip size of the main web bundle exceeds the budget. Run after `pnpm build`.
// The budget is the measured size plus about 10 percent; raise it deliberately, with a reason.
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BUDGET_BYTES = Number(process.env.RUNLANE_BUNDLE_BUDGET_BYTES ?? 0) || 333000;
const dir = new URL('../apps/web/dist/assets/', import.meta.url);

const entry = readdirSync(dir).filter((name) => /^index-.*\.js$/.test(name));
if (entry.length !== 1) {
  console.error(
    `Expected one main bundle (index-*.js) in apps/web/dist/assets, found ${entry.length}. Run "pnpm build" first.`,
  );
  process.exit(2);
}
const size = gzipSync(readFileSync(new URL(entry[0], dir))).length;
const kb = (n) => (n / 1024).toFixed(1);
console.log(`Main bundle ${entry[0]}: ${kb(size)} kB gzip (budget ${kb(BUDGET_BYTES)} kB)`);
if (size > BUDGET_BYTES) {
  console.error('Bundle size budget exceeded.');
  process.exit(1);
}
