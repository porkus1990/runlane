import { expect, test } from 'vitest';
import { deviceLabel, ipPrefix } from './device.ts';

test('device label is a family, never the full user agent', () => {
  const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0';
  expect(deviceLabel(ua)).toBe('Firefox / Linux');
  expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36 Edg/120.0')).toBe(
    'Edge / Windows',
  );
  expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1')).toBe('Safari / iOS');
  expect(deviceLabel(undefined)).toBeNull();
  expect(deviceLabel('???')).toBeNull();
});

test('addresses are shortened to /24 and /48', () => {
  expect(ipPrefix('203.0.113.77')).toBe('203.0.113.0/24');
  expect(ipPrefix('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
  expect(ipPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
  expect(ipPrefix('::1')).toBe('0:0:0::/48');
  expect(ipPrefix('nonsense')).toBeNull();
  expect(ipPrefix(undefined)).toBeNull();
});
