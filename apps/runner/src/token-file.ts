/** `--token-file`: keeps the token out of the process list and out of service definitions. */
import { readFileSync } from 'node:fs';

/** Removes the option from `argv` and puts the token where `parseCli` expects it. */
export function takeTokenFile(argv: string[], env: Record<string, string | undefined>): void {
  const at = argv.findIndex((a) => a === '--token-file' || a.startsWith('--token-file='));
  if (at < 0) return;
  const inline = argv[at]!.includes('=');
  const path = inline ? argv[at]!.slice('--token-file='.length) : argv[at + 1];
  if (!path) throw new Error('--token-file braucht einen Pfad.');
  let token: string;
  try {
    token = readFileSync(path === '-' ? 0 : path, 'utf8').trim();
  } catch {
    throw new Error(`Token-Datei nicht lesbar: ${path}`);
  }
  if (!token) throw new Error(`Token-Datei ist leer: ${path}`);
  argv.splice(at, inline ? 1 : 2);
  env.WERKBANK_RUNNER_TOKEN = token;
}
