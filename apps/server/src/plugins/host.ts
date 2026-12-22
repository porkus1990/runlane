/**
 * The plugin gateway of each run, inside the server process (AP 6.7a, `docs/sicherheit.md`). The
 * agent only gets the URL and its run token; plugin secrets stay here and in the plugin servers,
 * which are children of this process.
 */
import { createGateway, type Gateway, type GatewayOptions } from '@werkbank/mcp-gateway';
import type { Run } from '@werkbank/shared';
import type { AppContext } from '../context.ts';
import { toolGrantBinding, toolStillGranted, type RunPlugins } from './runtime.ts';

type Config = NonNullable<RunPlugins['config']>;

export function createPluginHost() {
  const prepared = new Map<string, Config>();
  const running = new Map<string, Promise<Gateway>>();

  return {
    /** What `claim` resolved for the run; used by the first call. */
    prepare(runId: string, config: Config): void {
      prepared.set(runId, config);
    },

    /**
     * Starts the plugin servers on first use. `config` rebuilds what a restart of the server has
     * lost; `null` means the run has no plugin tools.
     */
    open(
      run: Run,
      config: () => Config | null,
      options: Omit<GatewayOptions, 'config'>,
    ): Promise<Gateway> | null {
      let gateway = running.get(run.id);
      if (gateway) return gateway;
      const wanted = prepared.get(run.id) ?? config();
      if (!wanted) return null;
      gateway = createGateway({
        ...options,
        config: wanted,
        toolStillGranted: (tool) => toolStillGranted(wanted, tool),
        toolGrantBinding: (tool) => toolGrantBinding(wanted, tool),
      });
      running.set(run.id, gateway);
      gateway.catch(() => running.delete(run.id));
      return gateway;
    },

    /** The run ended or waits: its plugin servers end with it. */
    close(runId: string): void {
      prepared.delete(runId);
      const gateway = running.get(runId);
      running.delete(runId);
      void gateway?.then((g) => g.close()).catch(() => {});
    },

    async closeAll(): Promise<void> {
      prepared.clear();
      const open = [...running.values()];
      running.clear();
      await Promise.all(open.map((gateway) => gateway.then((g) => g.close()).catch(() => {})));
    },
  };
}

const hosts = new WeakMap<AppContext, ReturnType<typeof createPluginHost>>();

export function pluginHost(ctx: AppContext) {
  let host = hosts.get(ctx);
  if (!host) hosts.set(ctx, (host = createPluginHost()));
  return host;
}
