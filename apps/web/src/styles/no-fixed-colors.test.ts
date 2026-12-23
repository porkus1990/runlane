import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const src = new URL('../', import.meta.url);

// Declarations that may carry a fixed colour, each with its reason. tokens.css defines the names.
const allowed: [file: string, declaration: RegExp, reason: string][] = [
  ['styles/reference.css', /^mask-image:/, 'alpha mask of the artwork, not a visible colour'],
];

const colour =
  /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\([^)]*\)|(?<![-\w])(?:white|black|gr[ae]y|red|green|blue|yellow|orange)(?![-\w])/i;

/** `file: declaration` for every fixed colour. */
function fixedColours(file: string, css: string): string[] {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/[;{}]/)
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter((part) => /^[-a-z]+\s*:/i.test(part) && colour.test(part.slice(part.indexOf(':') + 1)))
    .filter((part) => !allowed.some(([name, pattern]) => name === file && pattern.test(part)))
    .map((part) => `${file}: ${part}`);
}

describe('stylesheets', () => {
  it('take every colour from tokens.css', () => {
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.css') && file !== 'styles/tokens.css');
    expect(files.length).toBeGreaterThan(10);
    const found = files.flatMap((file) =>
      fixedColours(file, readFileSync(new URL(file, src), 'utf8')),
    );
    expect(found).toEqual([]);
  });

  it('flags a fixed colour (negative control)', () => {
    expect(fixedColours('a.css', '.a { color: #123456 }')).toHaveLength(1);
    expect(fixedColours('a.css', '.a:hover { background: white; }')).toHaveLength(1);
    expect(fixedColours('a.css', '.green { color: var(--success); white-space: nowrap }')).toEqual(
      [],
    );
  });
});
