/**
 * Writes `docs/api/openapi.json` from the real route table (`pnpm openapi:generate`).
 * With `--baseline` it also (re)writes `docs/api/openapi.baseline.json`, the reference that the
 * contract test compares against: do that only when a breaking change is intended and announced.
 */
import { writeFileSync } from 'node:fs';
import {
  generateOpenApi,
  OPENAPI_FILE,
  BASELINE_FILE,
} from '../apps/server/src/openapi/generate.ts';

const { text, generic, total } = await generateOpenApi();
writeFileSync(OPENAPI_FILE, text);
if (process.argv.includes('--baseline')) writeFileSync(BASELINE_FILE, text);
console.log(`openapi.json: ${total} operations, ${generic.length} with a generic schema`);
