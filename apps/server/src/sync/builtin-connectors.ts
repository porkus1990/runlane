/** Built-in connectors, registered when the registry of an app is created (one line per connector). */
import type { AppContext } from '../context.ts';
import {
  DESCRIBE_CONFIG,
  createGitCliRemoteFactory,
  gitFilesFactory,
} from './connectors/git-files/index.ts';
import { gitIssuesFactoryFor } from './git-issues-link.ts';
import type { SyncRegistry } from './registry.ts';

export function registerBuiltinConnectors(
  registry: SyncRegistry,
  ctx: Pick<AppContext, 'config' | 'repos'>,
): void {
  registry.registerBuiltin(gitIssuesFactoryFor(ctx));
  registry.registerBuiltin(
    gitFilesFactory({ remote: createGitCliRemoteFactory({ dataDir: ctx.config.dataDir }) }),
    DESCRIBE_CONFIG,
  );
}
