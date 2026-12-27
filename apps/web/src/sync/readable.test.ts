import { describe, expect, it } from 'vitest';
import { readableText, shorten } from './readable.ts';

const body = (evidence: string, fields: string) =>
  `## Woran erkannt\n\n${evidence}\n\n## Quelle\n\ndocs/a.md\n\n## Aus dem Cockpit\n\n${fields}`;

describe('readableText', () => {
  it('puts the steps of the source first and keeps a short text whole', () => {
    expect(
      readableText(
        body(
          'Kurz.',
          '- type: recht\n- naechster_schritt: Anrufen\n- schritte: ["Eins: a","Zwei"]',
        ),
      ),
    ).toEqual({ steps: ['Anrufen', 'Eins: a', 'Zwei'], lead: 'Kurz.' });
  });

  it('shortens a long log at the end of a sentence', () => {
    const long = 'Alles gebaut und im Test, Stand vom 27.12. abends geprüft, Version läuft. ';
    const lead = readableText(body(long.repeat(100), '- type: x'))!.lead;
    expect(lead.length).toBeLessThanOrEqual(320);
    expect(lead.endsWith('Version läuft.')).toBe(true);
  });

  it('shows a cut-off step list as it is', () => {
    expect(readableText(body('A', '- schritte: ["Eins","Zw'))!.steps).toEqual(['["Eins","Zw']);
  });

  it('leaves every other text alone', () => {
    expect(readableText('')).toBeNull();
    expect(readableText('Nur Text')).toBeNull();
    expect(readableText('## Ziel\n\nText\n\n## Schritte\n\n- eins\n- zwei')).toBeNull();
  });
});

it('shorten cuts at a word if there is no sentence', () => {
  expect(shorten('wort '.repeat(20), 22)).toBe('wort wort wort wort …');
});
