/** `pnpm plugin new <id>`: a new plugin from `plugins/_template` (PLAN 9.4). */
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLUGIN_ID = /^[a-z][a-z0-9-]{0,39}$/;

export function createPlugin(pluginsDir: string, id: string): string {
  if (!PLUGIN_ID.test(id)) {
    throw new Error(`Ungültige Kennung „${id}“: Kleinbuchstaben, Ziffern und Bindestrich.`);
  }
  const target = join(pluginsDir, id);
  if (existsSync(target)) throw new Error(`${target} gibt es schon.`);
  cpSync(join(pluginsDir, '_template'), target, {
    recursive: true,
    filter: (source) => !source.endsWith('node_modules'),
  });
  const rewrite = (file: string, from: RegExp, to: string) => {
    const path = join(target, file);
    writeFileSync(path, readFileSync(path, 'utf8').replace(from, to));
  };
  rewrite('package.json', /@werkbank\/plugin-template/g, `@werkbank/plugin-${id}`);
  rewrite('werkbank.plugin.json', /template/g, id);
  rewrite('werkbank.plugin.json', /"Vorlage"/g, `"${id}"`);
  rewrite('src/tools.ts', /template/g, id);
  return target;
}
