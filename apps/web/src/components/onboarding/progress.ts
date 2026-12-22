export function readProgress<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem('werkbank.onboarding.' + key);
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}

export function writeProgress(key: string, value: unknown): void {
  try {
    localStorage.setItem('werkbank.onboarding.' + key, JSON.stringify(value));
  } catch {
    // The setup can continue when the browser restricts storage.
  }
}
