import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8');

/** Reads `--name: #rrggbb;` declarations from the first `:root` block. */
function palette(): Record<string, string> {
  const start = css.indexOf(':root');
  const block = css.slice(start, css.indexOf('}', start));
  const colors: Record<string, string> = {};
  for (const [, name, value] of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi))
    colors[name!] = value!;
  return colors;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

// Text colour on background, WCAG AA for normal text (4.5:1). Status colours are only used as text.
const pairs: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['muted', 'surface-2'],
  ['accent', 'bg'],
  ['accent', 'surface'],
  ['accent-text', 'accent'],
  ['danger', 'surface'],
  ['danger', 'bg'],
  ['success', 'surface'],
  ['success', 'bg'],
  ['warning', 'surface'],
  ['warning', 'bg'],
];

describe('colour variables meet WCAG AA', () => {
  // The workspace design is light only; a dark theme needs its own pairs here.
  const colors = palette();
  it('has no unchecked dark theme', () => {
    expect(css).not.toContain('prefers-color-scheme: dark');
  });
  it('defines every colour', () => {
    for (const name of new Set(pairs.flat())) expect(colors, name).toHaveProperty(name);
  });
  for (const [fg, bg] of pairs)
    it(`${fg} on ${bg} is at least 4.5:1`, () => {
      expect(contrast(colors[fg]!, colors[bg]!)).toBeGreaterThanOrEqual(4.5);
    });

  it('flags a failing pair (negative control)', () => {
    expect(contrast('#bbbbbb', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });
});
