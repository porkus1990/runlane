import { z } from 'zod';
import { baseShape } from '../common.ts';

/** AES-256-GCM encrypted value, all parts base64. Only the server can decrypt it. */
export const secretSchema = z.object({
  ...baseShape,
  ciphertext: z.string(),
  iv: z.string(),
  tag: z.string(),
  key_version: z.number().int().positive(),
});
export type Secret = z.infer<typeof secretSchema>;
