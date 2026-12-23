import { describe, expect, it } from 'vitest';
import { safeUrl } from './safe-url.ts';

describe('safeUrl', () => {
  it.each([
    'https://example.org/a',
    'http://example.org',
    'mailto:a@example.org',
    '/help/x',
    '#top',
    'a/b',
    '?q=1',
  ])('keeps %s', (url) => expect(safeUrl(url)).toBe(url));
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' java\tscript:alert(1)',
    'data:text/html,<script>1</script>',
    'vbscript:msgbox',
    'file:///etc/passwd',
    'blob:https://x/y',
  ])('drops %s', (url) => expect(safeUrl(url)).toBe(''));
});
