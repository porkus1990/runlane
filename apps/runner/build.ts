/** Single-file build of the runner (PLAN 4, AP 6.2): `node build.ts [outfile]`. */
import { chmodSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { RUNNER_VERSION } from '@runlane/runner-core/version';

const root = fileURLToPath(new URL('.', import.meta.url));
const outfile = resolve(process.argv[2] ?? `${root}dist/runlane-runner.mjs`);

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
  plugins: [
    {
      // The runner only reads its version; dependency specs of the workspace do not belong in the release file.
      name: 'manifest-version-only',
      setup(builder) {
        builder.onLoad({ filter: /[\\/]runner-core[\\/]package\.json$/ }, ({ path }) => ({
          contents: JSON.stringify({ version: JSON.parse(readFileSync(path, 'utf8')).version }),
          loader: 'json',
        }));
      },
    },
  ],
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
