/**
 * Browser settings of the Werkbank era were stored under `werkbank.*`. They are still read when the
 * `runlane.*` key is missing and are written under the new name (HR-2).
 */
type Reader = Pick<Storage, 'getItem'>;

/** Value under `key`, else under `legacyKey`; `null` if neither exists. */
export function getWithLegacy(storage: Reader, key: string, legacyKey: string): string | null {
  return storage.getItem(key) ?? storage.getItem(legacyKey);
}
