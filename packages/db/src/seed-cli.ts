/** `pnpm --filter @runlane/db seed [database file]`, default the database in `<RUNLANE_DATA>`. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './database.ts';
import { databasePathIn } from './database-file.ts';
import { seedDemo } from './seed.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const file =
  process.argv[2] ??
  databasePathIn(
    resolve(root, process.env['RUNLANE_DATA'] ?? process.env['WERKBANK_DATA'] ?? 'data'),
  );

const db = openDatabase(file);
console.log(
  seedDemo(db) ? `Demo-Workspace angelegt: ${file}` : 'Demo-Workspace ist schon vorhanden.',
);
db.$client.close();
