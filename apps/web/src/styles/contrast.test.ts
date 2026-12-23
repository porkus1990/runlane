import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** Reads the `--name: #rrggbb;` declarations of the rule that starts with `selector`. */
function palette(selector: string): Record<string, string> {
  const start = css.indexOf(`\n${selector} {`);
  const block = css.slice(start, css.indexOf('\n}', start));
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

const surfaces = ['bg', 'surface', 'surface-subtle', 'surface-2', 'surface-3', 'lane'];

// Text colour on background, WCAG AA for normal text (4.5:1).
const pairs: [string, string][] = [
  // Card numbers and other small grey identifiers use `muted`.
  ...surfaces.flatMap((bg): [string, string][] => [
    ['text', bg],
    ['text-2', bg],
    ['muted', bg],
  ]),
  ['muted', 'brand-wash'],
  ['text', 'brand-wash'],
  ['accent', 'brand-wash'],
  ['muted', 'brand-tint'],
  ['text', 'brand-tint'],
  ['text', 'brand-tint-strong'],
  ['accent', 'bg'],
  ['accent', 'surface'],
  ['accent', 'surface-2'],
  ['accent', 'brand-tint'],
  ['accent-strong', 'brand-tint'],
  ['accent-strong', 'brand-tint-strong'],
  ['accent-text', 'accent'],
  ['on-brand', 'brand'],
  ['on-brand', 'brand-hover'],
  ['warning', 'surface'],
  ['warning', 'bg'],
  ...['info', 'success', 'danger', 'purple'].flatMap((status): [string, string][] => [
    [status, 'surface'],
    [status, 'bg'],
    [status, `${status}-bg`],
  ]),
  ['inverse-text', 'inverse-bg'],
  ['inverse-text', 'inverse-bg-hover'],
];

describe.each([
  ['light', ':root'],
  ['dark', ":root[data-theme='dark']"],
])('%s colour variables meet WCAG AA', (_, selector) => {
  const colors = palette(selector);
  it('defines every colour', () => {
    for (const name of new Set(pairs.flat())) expect(colors, name).toHaveProperty(name);
  });
  for (const [fg, bg] of pairs)
    it(`${fg} on ${bg} is at least 4.5:1`, () => {
      expect(contrast(colors[fg]!, colors[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
});

describe('dark theme', () => {
  it('redefines every colour of the light one', () => {
    const names = (selector: string) => Object.keys(palette(selector)).sort();
    expect(names(":root[data-theme='dark']")).toEqual(names(':root'));
  });

  it('flags a failing pair (negative control)', () => {
    expect(contrast('#bbbbbb', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });
});
