/** Pure helpers of the team administration (kept free of React so they are unit-tested directly). */

export type RemoveMode = 'remove' | 'anonymize';

/** "Remove" must be confirmed by typing the member's email; anonymising only needs the click. */
export function removalConfirmed(mode: RemoveMode, typed: string, email: string): boolean {
  return mode === 'anonymize' || typed.trim().toLowerCase() === email.trim().toLowerCase();
}

/** Download name of a member export: the id only, never the email or name. */
export function exportFileName(id: string): string {
  return `runlane-export-${id.replace(/[^A-Za-z0-9_-]/g, '')}.json`;
}

export type MemberStatus = 'disabled' | 'mustChange' | 'deleted';

/** Status badges of a member, in display order. */
export function memberStatus(member: {
  disabled: boolean;
  must_change_password?: boolean;
  deleted?: boolean;
}): MemberStatus[] {
  return [
    ...(member.deleted ? (['deleted'] as const) : []),
    ...(member.disabled ? (['disabled'] as const) : []),
    ...(member.must_change_password ? (['mustChange'] as const) : []),
  ];
}

/** Saves JSON as a file through a temporary link. */
export function downloadJson(fileName: string, data: unknown): void {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
