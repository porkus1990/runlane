/** argon2id (the default algorithm of @node-rs/argon2, asserted in the tests). */
import { hash, verify } from '@node-rs/argon2';

export const hashPassword = (password: string): Promise<string> => hash(password);

export const verifyPassword = (hashed: string, password: string): Promise<boolean> =>
  verify(hashed, password);

let dummy: Promise<string> | undefined;

/** Spends the same time as a real check, so unknown e-mail addresses cannot be detected. */
export async function verifyDummy(password: string): Promise<void> {
  dummy ??= hash('werkbank-dummy-password');
  await verify(await dummy, password);
}
