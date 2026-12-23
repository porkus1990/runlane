import type { ServerEvent } from '@runlane/shared';

type Listener = { send(event: ServerEvent): void; close(): void };

/** In-process publish/subscribe behind the SSE endpoint. Services call `publish` after changes. */
export class EventHub {
  #listeners = new Set<Listener>();

  #held: (() => void)[] | null = null;

  publish(event: ServerEvent): void {
    this.defer(() => {
      for (const listener of this.#listeners) listener.send(event);
    });
  }

  /** Runs `effect` now, or once the surrounding `hold` succeeded. */
  defer(effect: () => void): void {
    if (this.#held) this.#held.push(effect);
    else effect();
  }

  /**
   * Holds back everything published or deferred while the synchronous `work` runs: it goes out
   * after `work` returned (i.e. after its transaction committed) and is dropped if it throws.
   */
  hold<T>(work: () => T): T {
    const outer = this.#held;
    const own: (() => void)[] = [];
    this.#held = own;
    let result: T;
    try {
      result = work();
    } finally {
      this.#held = outer;
    }
    for (const effect of own) this.defer(effect);
    return result;
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get size(): number {
    return this.#listeners.size;
  }

  closeAll(): void {
    for (const listener of this.#listeners) listener.close();
    this.#listeners.clear();
  }
}
