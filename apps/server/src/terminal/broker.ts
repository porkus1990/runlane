/**
 * Live web terminals on the server (AP 5.2): what the runner shows, the last part of it for viewers
 * who join later, and who watches. Kept in memory only, nothing is stored.
 */
import { redactTerminal } from '@werkbank/runner-core';
import type { Redactor } from '@werkbank/shared';

const HISTORY_CHARS = 256 * 1024;

export type TerminalUpdate =
  { type: 'state'; open: boolean; held: boolean } | { type: 'output'; data: string };
export type Viewer = (update: TerminalUpdate) => void;

interface Terminal {
  runnerId: string | null;
  history: string;
  held: boolean;
}

export class TerminalBroker {
  #redactor: Redactor;
  #terminals = new Map<string, Terminal>();
  #viewers = new Map<string, Set<Viewer>>();

  constructor(redactor: Redactor) {
    this.#redactor = redactor;
  }

  #open(runId: string, runnerId: string): Terminal {
    let terminal = this.#terminals.get(runId);
    if (!terminal) {
      terminal = { runnerId, history: '', held: false };
      this.#terminals.set(runId, terminal);
      this.#send(runId, { type: 'state', open: true, held: false });
    }
    return terminal;
  }

  output(runId: string, runnerId: string, data: string): void {
    const terminal = this.#open(runId, runnerId);
    const clean = redactTerminal(data, this.#redactor.redact);
    terminal.history = (terminal.history + clean).slice(-HISTORY_CHARS);
    this.#send(runId, { type: 'output', data: clean });
  }

  state(runId: string, runnerId: string, held: boolean): void {
    this.#open(runId, runnerId).held = held;
    this.#send(runId, { type: 'state', open: true, held });
  }

  close(runId: string): void {
    if (this.#terminals.delete(runId)) {
      this.#send(runId, { type: 'state', open: false, held: false });
    }
  }

  closeRunner(runnerId: string): void {
    for (const [runId, terminal] of this.#terminals) {
      if (terminal.runnerId === runnerId) this.close(runId);
    }
  }

  /** Gets the current state and history at once, then every update. */
  watch(runId: string, viewer: Viewer): () => void {
    const terminal = this.#terminals.get(runId);
    viewer({ type: 'state', open: !!terminal, held: terminal?.held ?? false });
    if (terminal?.history) viewer({ type: 'output', data: terminal.history });
    let viewers = this.#viewers.get(runId);
    if (!viewers) this.#viewers.set(runId, (viewers = new Set()));
    viewers.add(viewer);
    return () => {
      viewers.delete(viewer);
      if (viewers.size === 0) this.#viewers.delete(runId);
    };
  }

  #send(runId: string, update: TerminalUpdate): void {
    for (const viewer of this.#viewers.get(runId) ?? []) viewer(update);
  }
}
