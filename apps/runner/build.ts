/** Single-file build of the runner (PLAN 4, AP 6.2): `node build.ts [outfile]`. */
import { chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { RUNNER_VERSION } from '@werkbank/runner-core/version';

const root = fileURLToPath(new URL('.', import.meta.url));
const outfile = resolve(process.argv[2] ?? `${root}dist/werkbank-runner.mjs`);

await build({
  entryPoints: [`${root}src/bin.ts`],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Optional native module of the web terminal; loaded at runtime if installed next to the file.
  external: ['@lydell/node-pty'],
  // `ws` is CommonJS and loads Node modules with `require`.
  banner: {
    js: `// Runlane Runner ${RUNNER_VERSION}\nimport { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);`,
  },
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
