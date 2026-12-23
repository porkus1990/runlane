export { DESCRIBE_CONFIG, gitFilesConfigSchema, type GitFilesConfig } from './config.ts';
export {
  createGitFilesConnector,
  gitFilesFactory,
  pullRequestBranch,
  MAX_FILE_BYTES,
} from './connector.ts';
export { GitCliRemote, createGitCliRemoteFactory } from './git-cli.ts';
export type { GitFilesRemote, GitFilesRemoteFactory } from './remote.ts';
