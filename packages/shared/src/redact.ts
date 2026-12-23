/** Removes secrets from logs and run events (PLAN 8.4). */

const PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9]{16,}/g, // GitHub tokens
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g, // GitLab
  /sk-[A-Za-z0-9_-]{16,}/g, // Anthropic (sk-ant-…) and OpenAI
  /AIza[A-Za-z0-9_-]{30,}/g, // Google API key
  /ya29\.[A-Za-z0-9_-]{20,}/g, // Google access token
  /(?:wb[rw]?|rl[rw]?)_[A-Za-z0-9_.-]{20,}/g, // API, run and worker tokens (wb* = names before the rename)
  /1\/\/[A-Za-z0-9_-]{30,}/g, // Google refresh token
  /GOCSPX-[A-Za-z0-9_-]{16,}/g, // Google client secret
  /AKIA[0-9A-Z]{16}/g, // AWS access key id
  /xox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<=Bearer\s)[A-Za-z0-9._~+/=-]{8,}/g,
  /(?<=:\/\/[^/\s:@"]{1,100}:)[^/\s@"]+(?=@)/g, // password in a URL, e.g. clone URLs
];

export const REDACTED = '[redacted]';

export interface Redactor {
  /** Registers a known secret value so that it is replaced wherever it appears. */
  addSecret(value: string): void;
  /** Forgets a short-lived value, e.g. the token of an ended run. */
  removeSecret(value: string): void;
  redact(text: string): string;
  /** Redacts all strings inside a JSON-like value. */
  redactDeep<T>(value: T): T;
}

export function createRedactor(): Redactor {
  const secrets = new Set<string>();
  /** Longest first; rebuilt only after a change, every log line passes through here. */
  let ordered: string[] | null = null;
  /** A value and the way it appears inside a JSON string. */
  const forms = (value: string) => [value, JSON.stringify(value).slice(1, -1)];

  const redact = (text: string): string => {
    let result = text;
    // Longest first: a secret that contains another one must not leave its rest behind.
    ordered ??= [...secrets].sort((a, b) => b.length - a.length);
    for (const secret of ordered) {
      result = result.replaceAll(secret, REDACTED);
    }
    for (const pattern of PATTERNS) result = result.replace(pattern, REDACTED);
    return result;
  };

  const redactDeep = <T>(value: T): T => {
    if (typeof value === 'string') return redact(value) as T;
    if (Array.isArray(value)) return value.map(redactDeep) as T;
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [redact(key), redactDeep(entry)]),
      ) as T;
    }
    return value;
  };

  return {
    addSecret(value) {
      // Very short values would blank out ordinary text.
      if (value.length < 6) return;
      for (const form of forms(value)) {
        if (secrets.has(form)) continue;
        secrets.add(form);
        ordered = null;
      }
    },
    removeSecret(value) {
      for (const form of forms(value)) if (secrets.delete(form)) ordered = null;
    },
    redact,
    redactDeep,
  };
}
