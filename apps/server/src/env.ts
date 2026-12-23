/**
 * The only place of the server that reads `RUNLANE_*` / `WERKBANK_*` variables (DECISIONS E-01).
 * `RUNLANE_<X>` wins over the deprecated `WERKBANK_<X>`; each old name is reported once at startup.
 * The logic is shared with the runner and lives in `@runlane/runner-core`.
 */
export {
  aliasEnv,
  attachEnvLogger,
  readEnv,
  readSecretEnv,
  warnEnv,
  SECRET_FILE_MAX_BYTES,
  resetEnvAliasState,
  ENV_PREFIX,
  LEGACY_ENV_PREFIX,
} from '@runlane/runner-core/env-alias';
