/**
 * Hook of the visible (interactive) `claude-code`: appends every hook event to the run's event file,
 * which the runner follows. `PermissionRequest` is answered with "deny", the counterpart of
 * `--permission-prompts none` that only exists for `-p`: whatever headless runs deny is denied here
 * too instead of opening a dialog.
 *
 * Output format: https://code.claude.com/docs/en/hooks (PermissionRequest decision control).
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const MAX_TEXT = 32 * 1024;

export const DENY_MESSAGE =
  'Werkbank: Niemand kann diese Rückfrage beantworten, der Aufruf ist abgelehnt.';

async function report(eventsFile: string): Promise<void> {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += String(chunk);
  const event = JSON.parse(input) as { hook_event_name?: string };
  if (event.hook_event_name === 'PermissionRequest') {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'deny', message: DENY_MESSAGE },
        },
      }),
    );
  }
  const line = JSON.stringify(event, (_key, value: unknown) =>
    typeof value === 'string' && value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value,
  );
  appendFileSync(eventsFile, `${line}\n`);
}

// A failing report must not block the agent (only exit code 2 would).
export async function runReport(eventsFile: string): Promise<void> {
  await report(eventsFile).catch((error: unknown) => {
    process.stderr.write(`Werkbank: Ereignis nicht gemeldet: ${String(error)}\n`);
    process.exitCode = 1;
  });
}

// In the single-file build `bin.ts` calls it; there this module shares its URL with the runner.
if (
  import.meta.url.endsWith('/claude-code-report.ts') &&
  !!process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runReport(process.argv[2]!);
}
