/** Counting semaphores for runner resources, e.g. `{ "flutter-build": 1 }` (PLAN 6.9). */
export class Semaphores {
  #limits: Record<string, number>;
  #holders = new Map<string, string[]>();
  #queue: { resource: string; holder: string; grant: () => void }[] = [];

  constructor(limits: Record<string, number>) {
    this.#limits = limits;
  }

  /**
   * Waits for a slot and returns its release function. Resources without a configured limit are
   * unlimited.
   */
  acquire(resource: string, holder: string, signal?: AbortSignal): Promise<() => void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const onAbort = () => {
        this.#queue = this.#queue.filter((entry) => entry !== entry_);
        reject(signal!.reason);
      };
      const entry_ = {
        resource,
        holder,
        grant: () => {
          signal?.removeEventListener('abort', onAbort);
          this.#holders.set(resource, [...(this.#holders.get(resource) ?? []), holder]);
          let released = false;
          resolve(() => {
            if (released) return;
            released = true;
            this.#release(resource, holder);
          });
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.#queue.push(entry_);
      this.#drain();
    });
  }

  /** Frees everything a run still holds or waits for. */
  releaseHolder(holder: string): void {
    this.#queue = this.#queue.filter((entry) => entry.holder !== holder);
    for (const [resource, holders] of this.#holders) {
      this.#holders.set(
        resource,
        holders.filter((h) => h !== holder),
      );
    }
    this.#drain();
  }

  inUse(resource: string): number {
    return this.#holders.get(resource)?.length ?? 0;
  }

  #release(resource: string, holder: string): void {
    const holders = this.#holders.get(resource) ?? [];
    const index = holders.indexOf(holder);
    if (index >= 0) holders.splice(index, 1);
    this.#drain();
  }

  #drain(): void {
    // In arrival order per resource; a full resource does not block the others.
    for (const entry of [...this.#queue]) {
      if (this.inUse(entry.resource) >= (this.#limits[entry.resource] ?? Infinity)) continue;
      this.#queue.splice(this.#queue.indexOf(entry), 1);
      entry.grant();
    }
  }
}
