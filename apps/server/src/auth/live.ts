import type { AppContext } from '../context.ts';
import type { Auth } from './guard.ts';

/** Per instance. Every connection owns its cleanup and expires even while idle. */
export class LiveAccess {
  #connections = new Map<string, Set<() => void>>();
  watch(auth: Auth, ctx: AppContext, close: () => void) {
    const id = auth.kind === 'session' ? auth.sessionId : auth.token.id;
    const key = auth.kind + ':' + id;
    const listeners = this.#connections.get(key) ?? new Set();
    this.#connections.set(key, listeners);
    let timer: NodeJS.Timeout | undefined;
    const remove = () => {
      clearTimeout(timer);
      listeners.delete(stop);
      if (!listeners.size && this.#connections.get(key) === listeners)
        this.#connections.delete(key);
    };
    const stop = () => {
      remove();
      close();
    };
    listeners.add(stop);
    const check = () => {
      const row =
        auth.kind === 'session' ? ctx.repos.sessions.get(id) : ctx.repos.apiTokens.get(id);
      if (!row) return stop();
      if (row.expires_at) {
        const ms = Date.parse(row.expires_at) - Date.now();
        if (!(ms > 0)) return stop();
        timer = setTimeout(check, Math.min(ms, 2_000_000_000));
        timer.unref();
      }
    };
    check();
    return remove;
  }
  revoke(kind: Auth['kind'], id: string) {
    for (const stop of this.#connections.get(kind + ':' + id) ?? []) stop();
  }
}
