/**
 * Server side of the runner protocol: registers runners, hands out work, forwards reports to the
 * `Dispatcher` and notices lost runners. Message contents are never logged (secrets).
 *
 * Other modules get the hub with `runnerHub(app.ctx)`.
 */
import type { ErrLog } from '../log.ts';
import { randomUUID } from 'node:crypto';
import { RUNNER_PROTOCOL_VERSION, type ApiToken, type Runner } from '@runlane/shared';
import {
  HEARTBEAT_INTERVAL_MS,
  PUBLIC_RUN_VALUES,
  RUNNER_LOST_AFTER_MS,
  wireToServerSchema,
  type ApprovalOutcome,
  type Connection,
  type FoundRepo,
  type Message,
  type TerminalControl,
  type WireToRunner,
  type WireToServer,
} from '@runlane/runner-core';
import { isOlderVersion, RUNNER_VERSION } from '@runlane/runner-core/version';
import type { AppContext } from '../context.ts';
import { TerminalBroker } from '../terminal/broker.ts';
import { isStaleEpoch } from './fencing.ts';
import { consumeWorkerToken, isWorkerToken, WORKER_LABEL } from './worker-token.ts';
import { idleDispatcher, type Assignment, type Dispatcher } from './dispatcher.ts';

export type RunnerIdentity =
  | { kind: 'embedded' }
  /** The cloud executor inside the server (AP 5.4). */
  | { kind: 'cloud' }
  | { kind: 'remote'; token: ApiToken };

interface Session {
  identity: RunnerIdentity;
  connection: Connection;
  runnerId: string | null;
  runs: Set<string>;
  wantsWork: boolean;
  dispatching: boolean;
  queue: Promise<void>;
  /** Runs this connection was already told to stop (once is enough, HL-2). */
  fenced: Set<string>;
}

export interface HubOptions {
  lostAfterMs?: number;
  /**
   * A second connection with the token of a live one is refused; it only takes over when the
   * first one was silent this long (a reconnect after a network change). Shorter than
   * `lostAfterMs`, so the takeover happens before the runs of the silent runner are given up.
   */
  takeoverAfterMs?: number;
}

const EMBEDDED_NAME = 'Eingebaut';
const SCAN_TIMEOUT_MS = 60_000;
const CLOUD_NAME = 'GitHub Cloud';

export interface ScanResult {
  root: string | null;
  repos: FoundRepo[];
  error: string | null;
}

export class RunnerHub {
  /** Live web terminals of the connected runners (AP 5.2). */
  readonly terminals: TerminalBroker;
  #ctx: AppContext;
  #dispatcher: Dispatcher = idleDispatcher;
  #wrap: (dispatcher: Dispatcher) => Dispatcher = (dispatcher) => dispatcher;
  #sessions = new Map<string, Session>();
  #open = new Set<Session>();
  /** Last sign of life of runners that may still own runs. */
  #seen = new Map<string, number>();
  #examples = new Map<
    string,
    { session: Session; done: (result: 'ok' | 'git' | 'failed' | 'offline') => void }
  >();
  #scans = new Map<string, { session: Session; done: (result: ScanResult | null) => void }>();
  #lostAfterMs: number;
  #takeoverAfterMs: number;
  #timer: NodeJS.Timeout | null = null;
  #closed = false;
  #draining = false;
  /** Fenced runs already written to the audit log (`run:epoch`), so a flood stays one entry. */
  #fencedLogged = new Set<string>();
  #log: ErrLog = () => {};

  constructor(ctx: AppContext, options: HubOptions = {}) {
    this.#ctx = ctx;
    this.terminals = new TerminalBroker(ctx.redactor);
    this.#lostAfterMs = options.lostAfterMs ?? RUNNER_LOST_AFTER_MS;
    this.#takeoverAfterMs = options.takeoverAfterMs ?? 3 * HEARTBEAT_INTERVAL_MS;
  }

  setDispatcher(dispatcher: Dispatcher): void {
    this.#dispatcher = this.#wrap(dispatcher);
  }

  /**
   * Puts a layer around every dispatcher, also one set later (the import takes its analyses out
   * of the stream). Call once.
   */
  wrapDispatcher(wrap: (dispatcher: Dispatcher) => Dispatcher): void {
    this.#wrap = wrap;
    this.#dispatcher = wrap(this.#dispatcher);
  }

  /**
   * Starts watching for lost runners. Runners known from before a restart get the same grace
   * period to come back.
   */
  start(options: HubOptions & { log?: ErrLog } = {}): void {
    this.#lostAfterMs = options.lostAfterMs ?? this.#lostAfterMs;
    this.#takeoverAfterMs = options.takeoverAfterMs ?? this.#takeoverAfterMs;
    this.#log = options.log ?? this.#log;
    for (const runner of this.#ctx.repos.runners.list()) {
      if (!this.#sessions.has(runner.id)) {
        this.#seen.set(runner.id, Date.now());
        this.#setStatus(runner.id, 'offline');
      }
    }
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = setInterval(() => void this.sweep(), Math.min(10_000, this.#lostAfterMs / 3));
    this.#timer.unref();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    for (const example of this.#examples.values()) example.done('offline');
    for (const scan of this.#scans.values()) scan.done(null);
    for (const session of this.#open) session.connection.close();
    this.#open.clear();
    this.#sessions.clear();
  }

  /**
   * Shutdown: no more work is handed out (claims are ignored from now on). Returns the ids of the
   * embedded runner, whose runs end with this process; remote runners keep theirs and report
   * again after the restart.
   */
  beginDrain(): string[] {
    this.#draining = true;
    return [...this.#sessions.values()]
      .filter((session) => session.identity.kind === 'embedded' && session.runnerId)
      .map((session) => session.runnerId!);
  }

  get draining(): boolean {
    return this.#draining;
  }

  isConnected(runnerId: string): boolean {
    const session = this.#sessions.get(runnerId);
    return !!session && this.#tokenValid(session.identity);
  }

  hasAssignedRun(runId: string): boolean {
    return [...this.#sessions.values()].some((session) => session.runs.has(runId));
  }

  /** New work was queued: offer it to every waiting runner. */
  wake(): void {
    for (const session of this.#sessions.values()) void this.#dispatch(session);
  }

  /** `false` if no connected runner has the run; `reconcile` catches up after a reconnect. */
  cancel(runId: string): boolean {
    return this.#toRun(runId, { type: 'cancel', run_id: runId });
  }

  input(runId: string, text: string): boolean {
    return this.#toRun(runId, { type: 'input', run_id: runId, text });
  }

  approval(
    runId: string,
    approvalId: string,
    decision: ApprovalOutcome,
    note: string | null = null,
  ): boolean {
    return this.#toRun(runId, {
      type: 'approval',
      run_id: runId,
      approval_id: approvalId,
      decision,
      note,
    });
  }

  terminalControl(runId: string, control: TerminalControl): boolean {
    return this.#toRun(runId, { type: 'terminal_control', run_id: runId, control });
  }

  /** Tells a runner which cards are done, so that it can remove their worktrees. */
  retire(runnerId: string, cards: { slug: string; number: number }[]): void {
    const session = this.#sessions.get(runnerId);
    if (session && this.#tokenValid(session.identity)) {
      this.#send(session, { type: 'retire', cards });
    }
  }

  example(runnerId: string): Promise<'ok' | 'git' | 'failed' | 'offline'> {
    const session = this.#sessions.get(runnerId);
    if (!session || !this.#tokenValid(session.identity)) return Promise.resolve('offline');
    const request_id = randomUUID();
    return new Promise((resolve) => {
      const done = (reason: 'ok' | 'git' | 'failed' | 'offline') => {
        clearTimeout(timer);
        this.#examples.delete(request_id);
        resolve(reason);
      };
      const timer = setTimeout(() => done('failed'), 12_000);
      this.#examples.set(request_id, { session, done });
      this.#send(session, { type: 'example', request_id });
    });
  }

  /** Repositories below the runner's projects root; `null` if it does not answer. */
  scan(runnerId: string, timeoutMs = SCAN_TIMEOUT_MS): Promise<ScanResult | null> {
    const session = this.#sessions.get(runnerId);
    if (!session || !this.#tokenValid(session.identity)) return Promise.resolve(null);
    const request_id = randomUUID();
    return new Promise((resolve) => {
      const done = (result: ScanResult | null) => {
        clearTimeout(timer);
        this.#scans.delete(request_id);
        resolve(result);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      this.#scans.set(request_id, { session, done });
      this.#send(session, { type: 'scan', request_id });
    });
  }

  accept(connection: Connection, identity: RunnerIdentity): void {
    const session: Session = {
      identity,
      connection,
      runnerId: null,
      runs: new Set(),
      wantsWork: false,
      dispatching: false,
      queue: Promise.resolve(),
      fenced: new Set(),
    };
    this.#open.add(session);
    connection.onMessage((data) => {
      // One message after the other, so reports are stored in order.
      session.queue = session.queue
        .then(() => this.#receive(session, data))
        .catch((error: Error) => {
          this.#log('Runner-Nachricht nicht verarbeitet', error);
          connection.close();
        });
    });
    // Queued as well: what arrived before the close is still processed (a runner that stops).
    connection.onClose(() => {
      session.queue = session.queue.then(() => this.#disconnected(session));
    });
  }

  #disconnected(session: Session): void {
    this.#open.delete(session);
    for (const example of this.#examples.values())
      if (example.session === session) example.done('offline');
    for (const scan of this.#scans.values()) if (scan.session === session) scan.done(null);
    const id = session.runnerId;
    if (this.#closed || !id || this.#sessions.get(id) !== session) return;
    this.#sessions.delete(id);
    this.#setStatus(id, 'offline');
  }

  /** Gives up runners that were silent for too long. */
  async sweep(now = Date.now()): Promise<void> {
    for (const [runnerId, seen] of this.#seen) {
      if (now - seen < this.#lostAfterMs || this.#closed) continue;
      this.#seen.delete(runnerId);
      const session = this.#sessions.get(runnerId);
      this.#sessions.delete(runnerId);
      session?.connection.close();
      this.#setStatus(runnerId, 'offline');
      this.terminals.closeRunner(runnerId);
      try {
        await (this.#dispatcher.runnerSilent
          ? this.#dispatcher.runnerSilent(runnerId)
          : this.#dispatcher.runnerLost(runnerId));
      } catch (error) {
        this.#log('runnerLost fehlgeschlagen', error);
        this.#seen.set(runnerId, seen);
      }
    }
  }

  #send(session: Session, message: WireToRunner): void {
    session.connection.send(JSON.stringify(message));
  }

  #reject(session: Session, code: string, message: string): void {
    this.#send(session, { type: 'error', code, message });
    session.connection.close();
  }

  #toRun(runId: string, message: WireToRunner): boolean {
    for (const session of this.#sessions.values()) {
      if (!session.runs.has(runId) || !this.#tokenValid(session.identity)) continue;
      this.#send(session, message);
      return true;
    }
    return false;
  }

  #tokenValid(identity: RunnerIdentity): boolean {
    return this.#tokenState(identity) !== 'gone';
  }

  /**
   * `true` if the report of this runner for the run is outdated (HL-2): nothing may be stored. The
   * runner is told once to stop and keep its work (`stale_epoch`; older runners get `cancel`).
   */
  #fence(session: Session, runId: string, epoch: number | undefined): boolean {
    const run = this.#ctx.repos.runs.get(runId);
    if (!run || run.runner_id !== session.runnerId || !isStaleEpoch(run.epoch, epoch)) {
      return false;
    }
    const current = run.epoch ?? 0;
    if (!session.fenced.has(runId)) {
      session.fenced.add(runId);
      this.#send(
        session,
        epoch === undefined
          ? { type: 'cancel', run_id: runId }
          : { type: 'stale_epoch', run_id: runId, epoch: current },
      );
    }
    const key = `${runId}:${epoch ?? 'none'}`;
    if (!this.#fencedLogged.has(key)) {
      if (this.#fencedLogged.size >= 1000) this.#fencedLogged.clear();
      this.#fencedLogged.add(key);
      // Ids and numbers only, no project texts.
      this.#ctx.repos.auditLog.create({
        actor: 'system',
        action: 'run.report_fenced',
        target: runId,
        details: { runner_id: session.runnerId, reported_epoch: epoch ?? null, epoch: current },
      });
      this.#log(
        `Veralteter Bericht für Lauf ${runId} verworfen (Epoche ${epoch ?? '-'}/${current}).`,
      );
    }
    return true;
  }

  /**
   * `gone`: deleted, replaced, without the runner scope or run out. `expired`: a one-time worker
   * token that ran out or was used up; that only matters for connecting and for new assignments,
   * the running connection survives it (HW-1).
   */
  #tokenState(identity: RunnerIdentity): 'ok' | 'expired' | 'gone' {
    if (identity.kind !== 'remote') return 'ok';
    const token = this.#ctx.repos.apiTokens.get(identity.token.id);
    if (!token || token.hash !== identity.token.hash || !token.scopes.includes('runner'))
      return 'gone';
    if (token.expires_at === null || Date.parse(token.expires_at) > Date.now()) return 'ok';
    return isWorkerToken(token) ? 'expired' : 'gone';
  }

  /** A used-up one-time worker token ends with its first finished run. */
  #consumeWorkerToken(session: Session): void {
    if (session.identity.kind !== 'remote' || !isWorkerToken(session.identity.token)) return;
    consumeWorkerToken(this.#ctx, session.identity.token.id);
    this.#ctx.repos.auditLog.create({
      actor: 'system',
      action: 'runner.worker_token_consumed',
      target: session.identity.token.id,
      details: { runner_id: session.runnerId },
    });
  }

  async #receive(session: Session, data: string): Promise<void> {
    if (this.#closed) return;
    let json: unknown;
    let message: WireToServer;
    try {
      json = JSON.parse(data);
      const hello = json as { type?: unknown; protocol_version?: unknown };
      if (hello?.type === 'hello' && hello.protocol_version !== RUNNER_PROTOCOL_VERSION) {
        return this.#reject(
          session,
          'protocol.incompatible',
          `Der Server spricht Protokoll v${RUNNER_PROTOCOL_VERSION}. Bitte Runner und Server auf denselben Stand bringen.`,
        );
      }
      message = wireToServerSchema.parse(json);
    } catch {
      return this.#reject(session, 'protocol.invalid', 'Ungültige Nachricht.');
    }

    if (!this.#tokenValid(session.identity)) {
      return this.#reject(session, 'auth.token_revoked', 'Das Token gilt nicht mehr.');
    }
    if (message.type === 'hello') return this.#hello(session, message);
    const id = session.runnerId;
    if (!id || this.#sessions.get(id) !== session) {
      return this.#reject(session, 'protocol.no_hello', 'Zuerst „hello“ senden.');
    }
    this.#seen.set(id, Date.now());

    switch (message.type) {
      case 'example_result': {
        const example = this.#examples.get(message.request_id);
        if (example?.session === session) example.done(message.reason);
        return;
      }
      case 'scan_result': {
        const scan = this.#scans.get(message.request_id);
        if (scan?.session !== session) return;
        const { root, repos, error } = message;
        scan.done({ root, repos, error });
        return;
      }
      case 'heartbeat': {
        // Deleted tokens end the connection; an expired one only ends it with the run (HW-1).
        for (const [runId, epoch] of Object.entries(message.run_epochs ?? {})) {
          this.#fence(session, runId, epoch);
        }
        const current = message.storage && this.#ctx.repos.runners.get(id);
        this.#ctx.repos.runners.update(id, {
          last_seen_at: new Date().toISOString(),
          ...(current
            ? { capabilities: { ...current.capabilities, storage: message.storage } }
            : {}),
        });
        return;
      }
      case 'claim':
        session.wantsWork = true;
        void this.#dispatch(session);
        return;
      case 'event': {
        if (this.#fence(session, message.run_id, message.epoch)) return;
        const clean = { ...message, event: this.#ctx.redactor.redactDeep(message.event) };
        await this.#dispatcher.event(id, clean);
        this.#send(session, { type: 'ack', run_id: message.run_id, ref: message.seq });
        return;
      }
      // Only for runs this very runner was given.
      case 'terminal_output':
        if (session.runs.has(message.run_id)) {
          this.terminals.output(message.run_id, id, message.data);
        }
        return;
      case 'terminal_state':
        if (session.runs.has(message.run_id)) {
          this.terminals.state(message.run_id, id, message.held);
        }
        return;
      case 'workspace':
        if (this.#fence(session, message.run_id, message.epoch)) return;
        await this.#dispatcher.workspace(id, message);
        this.#send(session, { type: 'ack', run_id: message.run_id, ref: 'workspace' });
        return;
      case 'artifact':
        if (this.#fence(session, message.run_id, message.epoch)) return;
        return this.#dispatcher.artifact(id, message);
      case 'finished':
        if (this.#fence(session, message.run_id, message.epoch)) {
          // Only the cost receipt counts (the money was spent); the runner may drop the report
          // and the slot is free again.
          await this.#dispatcher.finished(id, this.#ctx.redactor.redactDeep(message));
          session.runs.delete(message.run_id);
          this.#consumeWorkerToken(session);
          this.#send(session, { type: 'ack', run_id: message.run_id, ref: 'finished' });
          this.#refreshStatus(session);
          return;
        }
        await this.#dispatcher.finished(id, this.#ctx.redactor.redactDeep(message));
        session.runs.delete(message.run_id);
        this.#consumeWorkerToken(session);
        this.terminals.close(message.run_id);
        this.#send(session, { type: 'ack', run_id: message.run_id, ref: 'finished' });
        this.#refreshStatus(session);
        this.wake();
        return;
    }
  }

  async #hello(session: Session, hello: Message<WireToServer, 'hello'>): Promise<void> {
    if (session.runnerId) return;
    const { identity } = session;
    if (this.#tokenState(identity) !== 'ok') {
      return this.#reject(session, 'auth.token_revoked', 'Das Token gilt nicht mehr.');
    }
    if (identity.kind === 'remote') {
      const worker = isWorkerToken(identity.token);
      // One-time tokens are always bound to a project; a global token is no worker token.
      if (worker && !identity.token.project_id) {
        return this.#reject(session, 'auth.worker_unbound', 'Das Worker-Token hat keine Bindung.');
      }
      if (!worker && hello.capabilities.labels.includes(WORKER_LABEL)) {
        return this.#reject(
          session,
          'auth.worker_token_required',
          'Worker brauchen ein Einmal-Token, das der Server für einen Lauf ausstellt.',
        );
      }
      // The second connection with the same token is refused, unless the first one is dead.
      const known = this.#ctx.repos.runners.list().find((r) => r.token_id === identity.token.id);
      const live = known ? this.#sessions.get(known.id) : undefined;
      if (known && live && Date.now() - (this.#seen.get(known.id) ?? 0) < this.#takeoverAfterMs) {
        return this.#reject(
          session,
          'runner.token_in_use',
          'Mit diesem Token ist schon ein Runner verbunden.',
        );
      }
    }
    const runner = this.#register(identity, hello);
    const previous = this.#sessions.get(runner.id);
    // A runner that takes over from its own silent connection keeps the runs of that one: a new
    // hello alone does not give them up (they end by lease or runtime if nobody works on them).
    const running = [...new Set([...hello.running_runs, ...(previous?.runs ?? [])])];
    session.runnerId = runner.id;
    session.runs = new Set(running);
    this.#sessions.set(runner.id, session);
    this.#seen.set(runner.id, Date.now());
    if (previous) {
      this.#reject(
        previous,
        'runner.replaced',
        'Ein anderer Runner hat sich mit demselben Token angemeldet.',
      );
    }
    this.#publish(runner.id);
    // Runs given up while the runner was away (outdated epoch) must stop before anything else.
    for (const runId of hello.running_runs) {
      if (this.#fence(session, runId, hello.run_epochs?.[runId])) session.runs.delete(runId);
    }
    const { cancel } = await this.#dispatcher.reconcile(runner.id, running);
    if (this.#sessions.get(runner.id) !== session) return;
    if (!this.#tokenValid(session.identity)) {
      return this.#reject(session, 'auth.token_revoked', 'Das Token gilt nicht mehr.');
    }
    const cancelled = new Set(cancel);
    // Keep an owned cancellation in the slot until the worker reports its final outcome.
    session.runs = new Set(
      [...session.runs].filter(
        (id) => !cancelled.has(id) || this.#ctx.repos.runs.get(id)?.runner_id === runner.id,
      ),
    );
    this.#refreshStatus(session);
    this.#send(session, {
      type: 'welcome',
      runner_id: runner.id,
      // The runner ends its agents itself only after the server has given the run up.
      lost_grace_ms: this.#ctx.config.runnerGraceMin * 60_000,
    });
    if (isOlderVersion(hello.version, RUNNER_VERSION)) {
      // Not fatal: the runner only logs it and keeps working (D-144).
      const message = `Der Runner ist veraltet (${hello.version}, Server ${RUNNER_VERSION}). Bitte aktualisieren (docs/betrieb.md).`;
      this.#send(session, { type: 'error', code: 'runner.outdated', message });
      this.#log(`${runner.name}: ${message}`);
    }
    for (const runId of cancel) {
      // A run given up while the runner was away was told to stop by `#fence` already (HL-2).
      if (!session.fenced.has(runId)) this.#send(session, { type: 'cancel', run_id: runId });
    }
  }

  /** One runner per token; its row is created at the first `hello`. */
  #register(identity: RunnerIdentity, hello: Message<WireToServer, 'hello'>): Runner {
    const { runners } = this.#ctx.repos;
    const values = {
      capabilities: hello.capabilities,
      limits: hello.limits,
      version: hello.version,
      status: 'online' as const,
      last_seen_at: new Date().toISOString(),
    };
    const existing = runners
      .list()
      .find((r) =>
        identity.kind === 'remote' ? r.token_id === identity.token.id : r.kind === identity.kind,
      );
    if (existing) return runners.update(existing.id, values)!;
    const base =
      identity.kind === 'remote'
        ? identity.token.name
        : identity.kind === 'cloud'
          ? CLOUD_NAME
          : EMBEDDED_NAME;
    let name = base;
    for (let n = 2; runners.findByName(name); n++) name = `${base} (${n})`;
    return runners.create({
      ...values,
      name,
      kind: identity.kind,
      token_id: identity.kind === 'remote' ? identity.token.id : null,
    });
  }

  async #dispatch(session: Session): Promise<void> {
    if (session.dispatching || this.#closed || this.#draining) return;
    session.dispatching = true;
    try {
      const id = session.runnerId!;
      while (session.wantsWork && this.#sessions.get(id) === session) {
        if (this.#tokenState(session.identity) !== 'ok')
          return this.#reject(session, 'auth.token_revoked', 'Das Token gilt nicht mehr.');
        const runner = this.#ctx.repos.runners.get(id);
        if (!runner || session.runs.size >= runner.limits.max_parallel) break;
        const assignment: Assignment | null = await this.#dispatcher.claim(runner);
        if (!assignment) break;
        // A revocation or replacement may have occurred while claim() was waiting.
        if (this.#sessions.get(id) !== session || this.#tokenState(session.identity) !== 'ok') {
          session.connection.close();
          break;
        }
        for (const [name, secret] of Object.entries(assignment.secrets)) {
          if (!PUBLIC_RUN_VALUES.has(name)) this.#ctx.redactor.addSecret(secret);
        }
        session.wantsWork = false;
        session.runs.add(assignment.run.id);
        this.#send(session, { type: 'assign', ...assignment });
        this.#refreshStatus(session);
      }
    } catch (error) {
      this.#log('Zuteilung fehlgeschlagen', error);
    } finally {
      session.dispatching = false;
    }
  }

  #refreshStatus(session: Session): void {
    const runner = this.#ctx.repos.runners.get(session.runnerId!);
    if (!runner) return;
    const status = session.runs.size >= runner.limits.max_parallel ? 'busy' : 'online';
    if (runner.status !== status) this.#setStatus(runner.id, status);
  }

  #setStatus(runnerId: string, status: Runner['status']): void {
    this.#ctx.repos.runners.update(runnerId, { status });
    this.#publish(runnerId);
  }

  #publish(runnerId: string): void {
    const runner = this.#ctx.repos.runners.get(runnerId);
    if (runner) {
      this.#ctx.events.publish({ type: 'runner.updated', project_id: null, data: runner });
    }
  }
}

const hubs = new WeakMap<AppContext, RunnerHub>();

export function runnerHub(ctx: AppContext): RunnerHub {
  let hub = hubs.get(ctx);
  if (!hub) hubs.set(ctx, (hub = new RunnerHub(ctx)));
  return hub;
}
