import { fileURLToPath } from 'node:url';
import { createPlugin } from './scaffold.ts';

const [command, id] = process.argv.slice(2);
if (command !== 'new' || !id) {
  console.error('Aufruf: pnpm plugin new <id>');
  process.exit(1);
}
try {
  const path = createPlugin(fileURLToPath(new URL('../../../plugins', import.meta.url)), id);
  console.log(`Plugin angelegt: ${path}\nJetzt „pnpm install“ ausführen.`);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
