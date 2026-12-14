import type { ServerEvent } from '@werkbank/shared';

type Listener = { send(event: ServerEvent): void; close(): void };

/** In-process publish/subscribe behind the SSE endpoint. Services call `publish` after changes. */
export class EventHub {
  #listeners = new Set<Listener>();

  publish(event: ServerEvent): void {
    for (const listener of this.#listeners) listener.send(event);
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
