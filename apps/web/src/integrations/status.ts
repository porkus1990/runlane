/**
 * The one place that says which service of the integrations directory is proven with a real
 * account. A service moves to `VERIFIED` only together with its evidence in
 * `docs/alpha-status.md`; simulated tests and test answers are not evidence.
 */
export const DIRECTORY = [
  'github',
  'gmail',
  'google-calendar',
  'linear',
  'sentry',
  'n8n',
  'googledrive',
  'notion',
  'jira',
] as const;

/** GitHub: pull request and merge observed in the preview. */
const VERIFIED: readonly string[] = ['github'];

export const serviceStatus = (id: string): 'verified' | 'experimental' =>
  VERIFIED.includes(id) ? 'verified' : 'experimental';
