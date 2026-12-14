/**
 * Hard locks (PLAN 7.5). They hold at every approval level and cannot be approved: no merge, no
 * force push or push to a main branch, no deleting or reconfiguring repositories, no payments.
 * A plugin tool is judged by the words of its name and by its arguments. The gateway applies them
 * before anything else, the server again when it is asked for an approval.
 */
import type { ToolEffect } from '@werkbank/shared';

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const GIT_HOST = /^(github|gitlab|gitea|git)$/;
const MONEY =
  /^(pay|pays|payment|payments|charge|charges|purchase|buy|payout|payouts|refund|refunds|checkout)$/;
const CHANGE = /^(delete|remove|destroy|update|edit|set|create|add|transfer|archive|rename)$/;
const REPO_SETTING =
  /^(protection|collaborator|collaborators|webhook|webhooks|secret|secrets|visibility|settings|ruleset|rulesets|permission|permissions)$/;

/** `null` means allowed, otherwise the reason shown to the agent. */
export function hardLock(
  toolId: string,
  effect: ToolEffect,
  input: Record<string, unknown>,
): string | null {
  if (effect === 'read') return null;
  const [plugin = '', ...rest] = toolId.split('.');
  const name = words(rest.join('.'));
  const has = (pattern: RegExp) => name.some((word) => pattern.test(word));
  const git = GIT_HOST.test(plugin);
  const repo = has(/^(repo|repos|repository|repositories)$/);

  if (has(/^merge$/) && (git || has(/^(pr|pull|branch|request|mr)$/))) {
    return 'Gesperrt: Mergen darf nur ein Mensch.';
  }
  const branch = String(input.branch ?? input.ref ?? '').replace(/^refs\/heads\//, '');
  const writesGit = has(/^push$/) || (git && has(/^(commit|file|files)$/));
  if (
    (has(/^push$/) && (has(/^force$/) || input.force === true)) ||
    (writesGit && /^(main|master)$/.test(branch))
  ) {
    return 'Gesperrt: kein Force-Push und kein Push auf den Standard-Branch.';
  }
  if (
    has(CHANGE) &&
    ((repo && has(/^(delete|destroy|transfer|archive|rename|update|edit)$/)) ||
      (git && has(REPO_SETTING)))
  ) {
    return 'Gesperrt: Repositories und ihre Einstellungen werden nicht geändert oder gelöscht.';
  }
  if (has(MONEY)) return 'Gesperrt: keine Zahlungen.';
  return null;
}
