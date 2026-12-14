import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const api = `http://127.0.0.1:${process.env['WERKBANK_PORT'] ?? 4317}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Keep the Host header so that the server's origin check accepts the dev server.
    proxy: { '/api': { target: api, changeOrigin: false, ws: true } },
  },
});
