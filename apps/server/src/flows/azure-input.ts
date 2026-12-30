/** Own file: `outbox.ts` needs the schema while it loads, and `azure.ts` can be in a cycle with it. */
import { idSchema } from '@runlane/shared';
import { z } from 'zod';

export const reviewNumber = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .transform(Number)
  .pipe(z.number().max(2147483647));
export const azureReviewInput = z.strictObject({
  repositories: idSchema,
  pipelines: idSchema,
  pullRequest: reviewNumber,
  build: reviewNumber,
});
