/** Link schemes allowed in rendered Markdown. Everything else (javascript:, data:, vbscript:, ...) is dropped. */
const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto']);

/**
 * `urlTransform` for react-markdown: keeps http(s), mailto and relative URLs, returns an empty string
 * for anything else. Control characters and whitespace are stripped first because browsers ignore
 * them inside a scheme (`java\tscript:`).
 */
export function safeUrl(url: string): string {
  // eslint-disable-next-line no-control-regex
  const compact = url.replace(/[\u0000- \u007f-\u009f]/g, '');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (scheme) return ALLOWED_SCHEMES.has(scheme[1]!.toLowerCase()) ? url.trim() : '';
  // No scheme: a relative reference. A colon before any "/", "?" or "#" would still be a scheme.
  return /^[^/?#]*:/.test(compact) ? '' : url.trim();
}
