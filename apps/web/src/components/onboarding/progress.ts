import { getWithLegacy } from '../../lib/legacy-storage.ts';

export function readProgress<T>(key: string, fallback: T): T {
  try {
    const value = getWithLegacy(
      localStorage,
      'runlane.onboarding.' + key,
      'werkbank.onboarding.' + key,
    );
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}

export function writeProgress(key: string, value: unknown): void {
  try {
    localStorage.setItem('runlane.onboarding.' + key, JSON.stringify(value));
  } catch {
    // The setup can continue when the browser restricts storage.
  }
}
