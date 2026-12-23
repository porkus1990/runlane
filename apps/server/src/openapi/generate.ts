import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '@runlane/db';
import { buildApp } from '../app.ts';
import { loadConfig } from '../config.ts';
import { VERSION } from '../version.ts';
import { apiRoutes, buildOpenApi } from './build.ts';

export const OPENAPI_FILE = fileURLToPath(
  new URL('../../../../docs/api/openapi.json', import.meta.url),
);
export const BASELINE_FILE = fileURLToPath(
  new URL('../../../../docs/api/openapi.baseline.json', import.meta.url),
);

/** Builds the real app on an in-memory database (nothing is started) and renders the document. */
export async function generateOpenApi() {
  const db = openDatabase(':memory:');
  const config = loadConfig({
    RUNLANE_LOG_LEVEL: 'silent',
    RUNLANE_WEB_DIST: 'does-not-exist',
    RUNLANE_MASTER_KEY: randomBytes(32).toString('base64'),
    RUNLANE_OWNER_EMAIL: 'owner@example.org',
    RUNLANE_OWNER_PASSWORD: 'generate-only-password-123',
    // Routes that exist only with single sign-on must be in the document too.
    RUNLANE_PUBLIC_URL: 'https://run.example.org',
    RUNLANE_OIDC_ISSUER: 'https://id.example.org',
    RUNLANE_OIDC_CLIENT_ID: 'generate',
    RUNLANE_OIDC_CLIENT_SECRET: 'generate-only-secret',
    RUNLANE_OIDC_OWNER_SUB: 'system',
  });
  const app = await buildApp({ config, db });
  try {
    const table = app.routeTable;
    const { document, generic } = buildOpenApi(table, VERSION);
    return {
      text: JSON.stringify(document, null, 2) + '\n',
      document,
      generic,
      total: apiRoutes(table).length,
    };
  } finally {
    await app.close();
    db.$client.close();
  }
}
