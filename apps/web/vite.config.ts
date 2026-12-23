import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { catalogProblems } from './src/i18n/catalog.ts';

const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const api = `http://127.0.0.1:${process.env['RUNLANE_PORT'] ?? process.env['WERKBANK_PORT'] ?? 4317}`;

// The production catalogs are immutable for the life of a build. Determine
// language availability once here, keeping the runtime check for HMR and tests.
function catalog(language: string) {
  const folder = new URL('./src/i18n/' + language + '/', import.meta.url);
  return Object.fromEntries(
    readdirSync(folder)
      .filter((name) => name.endsWith('.json'))
      .map((name) => [name.slice(0, -5), JSON.parse(readFileSync(new URL(name, folder), 'utf8'))]),
  );
}

export default defineConfig({
  define: {
    'import.meta.env.CATALOGS_MATCH': JSON.stringify(
      catalogProblems(catalog('de'), catalog('en')).length === 0,
    ),
  },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'runlane-static-compression',
      apply: 'build',
      // Compress only static bundles once. User-specific responses never enter these files.
      writeBundle({ dir }, bundle) {
        if (!dir) return;
        for (const name of Object.keys(bundle)) {
          if (!/^assets\/[A-Za-z0-9._-]+\.(?:js|css|svg)$/.test(name)) continue;
          const path = join(dir, name);
          const source = readFileSync(path);
          if (source.length < 1024) continue;
          const br = brotliCompressSync(source, {
            params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
          });
          const gzip = gzipSync(source, { level: 6 });
          if (br.length < source.length) writeFileSync(path + '.br', br);
          if (gzip.length < source.length) writeFileSync(path + '.gz', gzip);
        }
      },
    },
  ],
  // The catalogs and framework change less often than the product. Keep their cache
  // keys stable across UI edits without pulling the editor or terminal into the entry.
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'catalog-de', test: /[\\/]src[\\/]i18n[\\/]de[\\/].*\.json$/ },
            { name: 'catalog-en', test: /[\\/]src[\\/]i18n[\\/]en[\\/].*\.json$/ },
            { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'navigation', test: /[\\/]node_modules[\\/]@tanstack[\\/]/ },
            { name: 'schemas', test: /[\\/]node_modules[\\/]zod[\\/]/ },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    // Keep the Host header so that the server's origin check accepts the dev server.
    proxy: { '/api': { target: api, changeOrigin: false, ws: true } },
  },
});
