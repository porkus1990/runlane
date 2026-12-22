import { idSchema } from '@werkbank/shared';
import { z } from 'zod';

const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/);
const organizationSlug = slug.refine((value) => !value.includes('_'));
export const sentryId = z.string().regex(/^[1-9][0-9]{0,19}$/);
export const sentryProject = z.object({ id: sentryId, slug });
export const sentryTarget = z.strictObject({
  organization: organizationSlug,
  sentryProject: slug,
  project: idSchema,
});

export function storedSentryTarget({ last_check: _lastCheck, ...config }: Record<string, unknown>) {
  return sentryTarget.safeParse(config).data;
}

export const sentryProjectPath = (target: z.infer<typeof sentryTarget>) =>
  '/projects/' + target.organization + '/' + target.sentryProject + '/';
