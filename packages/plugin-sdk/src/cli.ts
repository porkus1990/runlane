import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planConnectorTest } from './connector-check.ts';
import { createPlugin } from './scaffold.ts';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const [command, arg] = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (command === 'new' && arg) {
  try {
    const path = createPlugin(`${repoRoot}plugins`, arg);
    console.log(`Plugin angelegt: ${path}\nJetzt „pnpm install“ ausführen.`);
  } catch (error) {
    fail((error as Error).message);
  }
} else if (command === 'test-connector' && arg) {
  // Runs the conformance tests (`runConnectorContract`) of the plugin's connectors.
  try {
    const plan = planConnectorTest(
      resolve(process.env['INIT_CWD'] ?? process.cwd(), arg),
      repoRoot,
    );
    const result = spawnSync('pnpm', ['exec', 'vitest', 'run', plan.testFileRelative], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
    process.exit(result.status ?? 1);
  } catch (error) {
    fail((error as Error).message);
  }
} else {
  fail('Aufruf: pnpm plugin new <id> | pnpm plugin test-connector <pfad>');
}
