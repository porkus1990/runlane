/**
 * `PreToolUse` hook for the Bash tool of `claude-code` (PLAN 7.5). Deny rules such as
 * `Bash(git push:*)` do not see into `sh -c "…"` (checked with Claude Code 2.1.346), so this looks
 * at the whole command line. It is one of three locks (deny rules, this hook, git configuration in
 * the environment), not a sandbox. Claude Code treats exit code 2 as "blocked".
 */
import { pathToFileURL } from 'node:url';

const VALUE = `("[^"]*"|'[^']*'|[^\\s;&|]+)`;
const PUSH = new RegExp(
  `\\bgit(\\.exe)?["']?(\\s+(-[Cc]\\s+${VALUE}|--?[^\\s;&|]+))*\\s+["']?(push|send-pack)\\b`,
);
const GH =
  /(^|[;&|(`"'\n/]|\$\()\s*gh(\.exe)?\s+(api|auth|pr|release|repo|run|secret|variable|workflow)\b/;

/** `null` means allowed, otherwise the reason shown to the agent. */
export function blockedCommand(command: string): string | null {
  const joined = command.replace(/\\\r?\n/g, ' ');
  if (PUSH.test(joined)) {
    return 'Werkbank: git push ist gesperrt. Nur committen; der Runner pusht und öffnet den PR.';
  }
  if (GH.test(joined)) return 'Werkbank: die GitHub-CLI (gh) ist gesperrt.';
  return null;
}

export async function runGuard(): Promise<void> {
  let input = '';
  for await (const chunk of process.stdin) input += String(chunk);
  let command: unknown;
  try {
    command = (JSON.parse(input) as { tool_input?: { command?: unknown } }).tool_input?.command;
  } catch {
    // Unreadable input: block rather than let an unchecked command through.
    process.stderr.write('Werkbank: Befehl konnte nicht geprüft werden.\n');
    process.exitCode = 2;
    return;
  }
  const reason = typeof command === 'string' ? blockedCommand(command) : null;
  if (reason) {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
}

// In the single-file build this module shares its URL with the whole runner, hence the name check.
const direct =
  import.meta.url.endsWith('/claude-code-guard.ts') &&
  !!process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (direct) await runGuard();
