#!/usr/bin/env node
// Moves a `docker-compose.override.yml` from the old service name `werkbank` to `runlane`
// (docs/umbenennung.md). Dry run by default; `--write` changes the file and keeps a copy.
//
//   node scripts/migrate-compose-override.mjs [file] [--write]
//
// It edits single lines, so comments and everything else stay as they are. Values are never
// printed: the file may hold secrets.
import { copyFileSync, constants, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const indentOf = (line) => line.length - line.trimStart().length;

export function migrate(text) {
  const lines = text.split('\n');
  const changes = [];
  const warnings = [];

  // Where each line sits: section (top-level key), service and property of that service.
  const context = [];
  let section, service, property, serviceIndent, propertyIndent;
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r$/, '');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = indentOf(line);
    const key = /^["']?([\w.-]+)["']?\s*:(\s|$)/.exec(trimmed)?.[1];
    if (indent === 0) {
      section = key;
      service = property = serviceIndent = propertyIndent = undefined;
    } else if (section === 'services') {
      serviceIndent ??= indent;
      if (indent === serviceIndent) {
        service = key;
        property = propertyIndent = undefined;
        context[index] = { header: true, service };
        continue;
      }
      propertyIndent ??= indent;
      if (indent === propertyIndent && !trimmed.startsWith('-')) property = key;
    }
    context[index] = { section, service, property, indent };
  }

  const services = context.filter((c) => c?.header).map((c) => c.service);
  if (services.includes('werkbank') && services.includes('runlane'))
    throw new Error('The file has both services "werkbank" and "runlane"; merge them by hand.');
  const ours = (name) => name === 'werkbank' || name === 'runlane';

  // Variables that already have their new name, so that no key appears twice.
  const variable = /^(\s*(?:-\s*)?["']?)(RUNLANE|WERKBANK)_([A-Z0-9_]+)/;
  const present = new Set();
  for (const [index, line] of lines.entries()) {
    const c = context[index];
    const match = c && ours(c.service) && c.property === 'environment' && variable.exec(line);
    if (match && match[2] === 'RUNLANE') present.add(match[3]);
  }

  const change = (index, next, what) => {
    lines[index] = next;
    changes.push({ line: index + 1, what });
  };

  for (const [index, line] of lines.entries()) {
    const c = context[index];
    if (!c) continue;
    if (c.header) {
      if (c.service === 'werkbank')
        change(index, line.replace('werkbank', 'runlane'), 'service werkbank -> runlane');
      continue;
    }
    if (c.section !== 'services') continue;

    // References to the service from anywhere in `services`.
    if (c.property === 'depends_on') {
      const next = line
        .replace(/^(\s*-\s*["']?)werkbank(["']?\s*(?:#.*)?\r?)$/, '$1runlane$2')
        .replace(/^(\s*["']?)werkbank(["']?\s*:)/, '$1runlane$2')
        .replace(/^(\s*depends_on\s*:\s*\[[^\]]*?)\bwerkbank\b(?![\w-])/, '$1runlane');
      if (next !== line) change(index, next, 'depends_on werkbank -> runlane');
      continue;
    }
    if (/\bservice:werkbank\b(?![\w-])/.test(line)) {
      change(index, line.replace('service:werkbank', 'service:runlane'), 'service:werkbank');
      continue;
    }
    if (!ours(c.service)) continue;

    if (c.property === 'image') {
      const next = line.replace(
        /^(\s*image\s*:\s*["']?)werkbank:local(?![\w.-])/,
        '$1runlane:local',
      );
      if (next !== line) change(index, next, 'image werkbank:local -> runlane:local');
      continue;
    }
    if (c.property !== 'environment') continue;
    if (/environment\s*:\s*[[{]/.test(line) && line.includes('WERKBANK_')) {
      warnings.push(`line ${index + 1}: inline "environment" is not changed; edit it by hand.`);
      continue;
    }
    const match = variable.exec(line);
    if (!match || match[2] !== 'WERKBANK') continue;
    const [start, lead, , name] = match;
    if (present.has(name)) {
      warnings.push(
        `line ${index + 1}: WERKBANK_${name} is not changed, RUNLANE_${name} is already set.`,
      );
      continue;
    }
    let rest = line.slice(start.length);
    // A variable without a value is passed through from the host, under its old name.
    const list = lead.trimStart().startsWith('-');
    const bare = (list ? /^(["']?)(\s*(?:#.*)?\r?)$/ : /^(["']?\s*:)(\s*(?:#.*)?\r?)$/).exec(rest);
    if (bare)
      rest = list
        ? `=\${WERKBANK_${name}}${bare[1]}${bare[2]}`
        : `${bare[1]} \${WERKBANK_${name}}${bare[2]}`;
    change(index, `${lead}RUNLANE_${name}${rest}`, `WERKBANK_${name} -> RUNLANE_${name}`);
  }
  return { text: lines.join('\n'), changes, warnings };
}

function main(args) {
  const write = args.includes('--write');
  const unknown = args.find((a) => a.startsWith('--') && a !== '--write');
  if (unknown) throw new Error(`Unknown option ${unknown}`);
  const file = args.find((a) => !a.startsWith('--')) ?? 'docker-compose.override.yml';
  if (!existsSync(file)) {
    console.log(`${file} does not exist; nothing to do.`);
    return;
  }
  const { text, changes, warnings } = migrate(readFileSync(file, 'utf8'));
  for (const entry of changes) console.log(`line ${entry.line}: ${entry.what}`);
  for (const warning of warnings) console.log(`Note: ${warning}`);
  if (!changes.length) return console.log('Nothing to change.');
  if (!write) return console.log('Dry run: nothing written. Run again with --write.');
  let backup = `${file}.bak`;
  for (let n = 1; existsSync(backup); n++) backup = `${file}.bak.${n}`;
  copyFileSync(file, backup, constants.COPYFILE_EXCL);
  writeFileSync(file, text);
  console.log(`Written. The previous file is kept as ${backup}. Check with: docker compose config`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
