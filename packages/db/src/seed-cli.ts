/** `pnpm --filter @werkbank/db seed [database file]`, default `<WERKBANK_DATA>/werkbank.db`. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './database.ts';
import { seedDemo } from './seed.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const file =
  process.argv[2] ?? resolve(root, process.env['WERKBANK_DATA'] ?? 'data', 'werkbank.db');

const db = openDatabase(file);
console.log(
  seedDemo(db) ? `Demo-Workspace angelegt: ${file}` : 'Demo-Workspace ist schon vorhanden.',
);
db.$client.close();
