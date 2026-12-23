/** The owner that `owner.setup.ts` creates; specs start signed in with `signedIn`. */
export const owner = {
  name: 'Testbesitzer',
  email: 'owner@example.org',
  password: 'e2e-password-123',
};

/** Session of the owner, written by the setup project (`test-results` is not committed). */
export const signedIn = `${process.env['E2E_OUTPUT'] ?? 'test-results'}/.auth/owner.json`;
