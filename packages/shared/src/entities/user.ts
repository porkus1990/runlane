import { z } from 'zod';
import { baseShape } from '../common.ts';

export const USER_ROLES = ['owner', 'member'] as const;

export const userSchema = z.object({
  ...baseShape,
  email: z.email(),
  name: z.string().min(1),
  password_hash: z.string(),
  role: z.enum(USER_ROLES),
  must_change_password: z.boolean(),
  /** Set when the account was anonymised (HD-2); such accounts cannot log in. */
  deleted_at: z.string().nullable(),
  passkeys: z.array(z.record(z.string(), z.unknown())),
});
export type User = z.infer<typeof userSchema>;

/** User as returned by the API. */
export const publicUserSchema = userSchema.omit({ password_hash: true, passkeys: true });
export type PublicUser = z.infer<typeof publicUserSchema>;

export const passwordSchema = z.string().min(10).max(200);

export const loginSchema = z.object({ email: z.email(), password: z.string().min(1).max(200) });
export type LoginInput = z.infer<typeof loginSchema>;

/** Creates the owner account on first start; `token` is the one-time setup token from the server log. */
export const setupSchema = z.object({
  token: z.string().min(1),
  email: z.email(),
  name: z.string().min(1).max(100),
  password: passwordSchema,
});
export type SetupInput = z.infer<typeof setupSchema>;
