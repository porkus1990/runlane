/** Server-side rules for new passwords. The client may show hints, but never decides. */
import { z } from 'zod';
import { AppError } from '../errors.ts';
import { COMMON_PASSWORDS } from './common-passwords.ts';

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

/** Input bound for request bodies; the actual rules live in `assertPasswordPolicy`. */
export const newPasswordInput = z.string().min(1).max(1024);

export type PasswordProblem = 'too_short' | 'too_long' | 'too_common' | 'is_email';

export function passwordProblem(password: string, email: string): PasswordProblem | null {
  if (password.length > PASSWORD_MAX_LENGTH) return 'too_long';
  if (password.length < PASSWORD_MIN_LENGTH) return 'too_short';
  const plain = password.toLowerCase();
  if (plain === email.toLowerCase()) return 'is_email';
  // Also catch a common word with only trailing digits or symbols added ("password!!!!!!").
  const stem = plain.replace(/[\d!@#$%^&*._-]+$/u, '');
  if (COMMON_PASSWORDS.has(plain) || (stem.length >= 6 && COMMON_PASSWORDS.has(stem)))
    return 'too_common';
  return null;
}

const messages: Record<PasswordProblem, [string, string]> = {
  too_short: ['auth.password_too_short', 'Das Passwort ist zu kurz (mindestens 12 Zeichen).'],
  too_long: ['auth.password_too_long', 'Das Passwort ist zu lang (höchstens 256 Zeichen).'],
  too_common: ['auth.password_too_common', 'Dieses Passwort ist zu häufig und leicht zu erraten.'],
  is_email: ['auth.password_is_email', 'Das Passwort darf nicht der E-Mail-Adresse entsprechen.'],
};

export function assertPasswordPolicy(password: string, email: string): void {
  const problem = passwordProblem(password, email);
  if (!problem) return;
  const [code, text] = messages[problem];
  throw new AppError(400, code, text);
}
