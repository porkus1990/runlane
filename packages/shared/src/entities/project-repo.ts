import { z } from 'zod';
import { baseShape, idSchema } from '../common.ts';

export const GIT_PROVIDERS = ['github', 'gitea', 'gitlab', 'local'] as const;
export const gitProviderSchema = z.enum(GIT_PROVIDERS);
export type GitProviderId = z.infer<typeof gitProviderSchema>;

export const projectRepoSchema = z.object({
  ...baseShape,
  project_id: idSchema,
  connection_id: idSchema.nullable(),
  provider: gitProviderSchema,
  owner: z.string(),
  name: z.string().min(1),
  default_branch: z.string().min(1),
  local_path: z.string().nullable(),
  /** Per-runner overrides of `local_path`, keyed by runner id. */
  runner_paths: z.record(z.string(), z.string()),
  primary: z.boolean(),
});
export type ProjectRepo = z.infer<typeof projectRepoSchema>;
