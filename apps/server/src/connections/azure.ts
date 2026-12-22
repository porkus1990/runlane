import { idSchema } from '@werkbank/shared';
import { z } from 'zod';
import { AppError } from '../errors.ts';

export const azureNumber = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^[1-9]\d{0,9}$/)
      .transform(Number),
  ])
  .pipe(z.number().int().positive().max(2147483647));
export const azureGuid = z.guid().transform((id) => id.toLowerCase());
export const azureWorkItemFields = 'System.Title,System.State,System.TeamProject';

const target = z.strictObject({
  tenant: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,49}[a-z0-9]$/),
  scope: idSchema,
  azureProject: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u),
});
export const azureTarget = z.discriminatedUnion('access', [
  target.extend({ access: z.literal('work_items'), sample: azureNumber.transform(String) }),
  target.extend({ access: z.literal('repos'), repository: azureGuid }),
  target.extend({ access: z.literal('pipelines'), repository: azureGuid }),
  target.extend({ access: z.literal('comments'), sample: azureNumber.transform(String) }),
]);
export type AzureTarget = z.output<typeof azureTarget>;

export function azureConfig(config: Record<string, unknown>) {
  const { last_check: _check, ...fields } = config;
  const parsed = azureTarget.safeParse(fields);
  if (!parsed.success)
    throw new AppError(400, 'flows.azure_target', 'Azure DevOps-Ziel und Zugriff prüfen.');
  return parsed.data;
}

export const azureOrigin = (organization: string) => 'https://dev.azure.com/' + organization;
export const azureWorkItem = z.object({
  id: azureNumber,
  rev: azureNumber,
  fields: z.object({
    'System.Title': z.string().trim().min(1),
    'System.State': z.string().trim().min(1),
    'System.TeamProject': z.string(),
  }),
});
export const azureRepository = z.object({
  id: azureGuid,
  project: z.object({ id: azureGuid, name: z.string() }),
});
export const matchesAzureProject = (configured: string, actual: string) =>
  configured.toLowerCase() === actual.toLowerCase();
export const azureWorkItemPath = (id: string) =>
  '/_apis/wit/workitems/' + id + '?api-version=7.1&fields=' + azureWorkItemFields;

export function azureEndpoint(config: Record<string, unknown>, secret: string) {
  const target = azureConfig(config);
  if (!/^[a-zA-Z0-9]{52,84}$/.test(secret))
    throw new AppError(400, 'flows.azure_auth', 'Azure DevOps-PAT prüfen.');
  const url = azureOrigin(target.tenant) + '/' + encodeURIComponent(target.azureProject);
  const headers = { Authorization: 'Basic ' + Buffer.from(':' + secret).toString('base64') };
  if (target.access === 'repos') {
    return {
      url,
      headers,
      probe: '/_apis/git/repositories/' + target.repository + '?api-version=7.1',
      valid(data: unknown) {
        const repository = azureRepository.safeParse(data).data;
        return (
          repository?.id === target.repository &&
          matchesAzureProject(target.azureProject, repository.project.name)
        );
      },
    };
  }
  if (target.access === 'pipelines') {
    return {
      url,
      headers,
      probe:
        '/_apis/build/builds?api-version=7.1&$top=1&repositoryType=TfsGit&repositoryId=' +
        target.repository,
      valid: (data: unknown) =>
        z
          .object({ count: z.number().int().nonnegative(), value: z.array(z.unknown()) })
          .safeParse(data).success,
    };
  }
  return {
    url,
    headers,
    probe: azureWorkItemPath(target.sample),
    valid(data: unknown) {
      const item = azureWorkItem.safeParse(data).data;
      return (
        String(item?.id) === target.sample &&
        item !== undefined &&
        matchesAzureProject(target.azureProject, item.fields['System.TeamProject'])
      );
    },
  };
}
