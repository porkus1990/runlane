const PREFIX = /^(github_pat_|gh[pousr]_|glpat-|sk-ant-(?:api\d+-)?|sk-)/;

/** `ghp_…a1F3`: the recognisable prefix and the last four characters, nothing else. */
export function maskSecret(value: string): string {
  const prefix = PREFIX.exec(value)?.[0] ?? '';
  // Short values would give away too large a part of themselves.
  const tail = value.length - prefix.length >= 12 ? value.slice(-4) : '';
  return `${prefix}…${tail}`;
}
