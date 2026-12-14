#!/usr/bin/env node
/**
 * Stands in for an agent CLI in tests. Behaviour comes from environment variables: `FAKE_OUTPUT`
 * (file to print), `FAKE_EXIT`, `FAKE_HANG`, `FAKE_REPORT` (file to write what it was called with),
 * `FAKE_READ` (file whose content goes into the report).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('fake-cli 1.2.3');
  process.exit(0);
}
if (args[0] === 'login') process.exit(1);
if (args[0] === 'models') {
  console.log('Available:\nacme/small\nacme/large');
  process.exit(0);
}

let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
const env = process.env;
if (env.FAKE_REPORT) {
  const read =
    env.FAKE_READ && existsSync(env.FAKE_READ) ? readFileSync(env.FAKE_READ, 'utf8') : null;
  writeFileSync(env.FAKE_REPORT, JSON.stringify({ args, stdin, env, read }));
}
if (env.FAKE_OUTPUT) process.stdout.write(readFileSync(env.FAKE_OUTPUT));
if (env.FAKE_HANG) {
  process.on('SIGINT', () => {});
  setInterval(() => {}, 1000);
} else {
  if (env.FAKE_EXIT) process.stderr.write('\u001b[31mkaputt\u001b[0m\n');
  process.exitCode = Number(env.FAKE_EXIT ?? 0);
}
