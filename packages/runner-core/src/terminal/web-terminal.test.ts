import { describe, expect, test, vi } from 'vitest';
import { createRedactor } from '@werkbank/shared';
import { safeInput, terminalControlSchema } from './control.ts';
import { createTerminalStream, redactTerminal } from './stream.ts';

const redactor = createRedactor();
redactor.addSecret('s3cret-value-123');
const redact = (text: string) => redactTerminal(text, redactor.redact);

describe('input', () => {
  test('no escapes, no control keys, no mode characters', () => {
    expect(safeInput('  hallo\r\nwelt ')).toBe('hallo\nwelt');
    expect(safeInput('a\x1b[201~\r\x03\x07b')).toBe('a[201~\nb');
    for (const text of ['!ls', '/permissions', '#merk dir', '& los', '​!ls', '\x1b!ls']) {
      expect(safeInput(text)).toMatch(/^Antwort: /);
    }
    expect(safeInput('\x1b\x03')).toBe('');
  });

  test('only the fixed actions and keys exist', () => {
    for (const bad of [
      { type: 'data', data: '!ls\r' },
      { type: 'key', key: 'shift-tab' },
      { type: 'resize', cols: 1, rows: 1 },
      { type: 'text', text: '' },
    ]) {
      expect(terminalControlSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('redaction of the stream', () => {
  test('across colour codes, cursor movement and line wraps', () => {
    expect(redact('x \x1b[32ms3cret\x1b[0m-value-\r\n123 y')).toBe(
      'x \x1b[32m[redacted]\x1b[0m\r\n y',
    );
    const token = `ghp_${'A'.repeat(10)}\x1b[1C${'B'.repeat(10)}`;
    expect(redact(`${token} ok`)).not.toContain('BBBB');
    expect(redact('\x1b[1mharmlos\x1b[0m')).toBe('\x1b[1mharmlos\x1b[0m');
  });

  test('a secret split between two chunks is held back until it is whole', () => {
    vi.useFakeTimers();
    let out = '';
    const stream = createTerminalStream(redactor.redact, (data) => (out += data));
    stream.push('Wert: s3cret-va');
    vi.advanceTimersByTime(50);
    expect(out).toBe('Wert: ');
    stream.push('lue-123 und ghp_');
    vi.advanceTimersByTime(50);
    stream.push('C'.repeat(30));
    vi.advanceTimersByTime(1_000);
    expect(out).toBe('Wert: [redacted] und [redacted]');
    vi.useRealTimers();
  });
});
