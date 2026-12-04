import { randomBetween, type Clock, type Random } from './clock';
import { errorAction, errorCode, errorMessage, errorStatus, WebAutomationError } from './errors';
import type { AutomationEmit } from './events';

export type QueueEntryStatus = 'queued' | 'running' | 'waiting-retry' | 'done' | 'failed' | 'cancelled';

export interface QueueEntry {
  key: string;
  /** What the entry is, for people (a job's title): the queue reader shows it in place of the key. */
  label?: string;
  input: unknown;
  /** The caller's own bookkeeping, such as a status check's poll count: saved with the entry and handed back with its
   * result, never sent to the target. */
  context?: unknown;
  /** Sent with every attempt of this entry, so a retried or interrupted call never creates a second result. */
  idempotencyKey: string;
  status: QueueEntryStatus;
  attempts: number;
  lastError: string | null;
  /** The HTTP status the last failed attempt got, when it got one. */
  lastStatus?: number | null;
  result: unknown;
  nextAttemptAt: number | null;
  delivered: boolean;
  updatedAt: number;
  /** Unreachable: the site's origin it waits on (the network back, or the site again), and isn't tried until then. */
  waitingFor?: string | null;
  /** Done while its script collects results (`collect`): its result is in the spool, not here. */
  spooled?: boolean;
}

export interface QueueConfig {
  concurrency: number;
  minIntervalMs: number;
  jitterMs: number;
  retry: {
    statuses: number[];
    codes: string[];
    maxAttempts: number;
    baseDelayMs: number;
    maxDelayMs: number;
  };
}

/** Saved in the document's queue block when the document is saved; plain JSON. */
export interface QueueState {
  entries: QueueEntry[];
  paused: boolean;
  pauseReason: string | null;
  /** What the service said when its response paused the queue (pauseReason "response"), such as that quota ran out. */
  pauseMessage?: string | null;
  /** True after the document is reopened until the user resumes; nothing runs unattended. */
  awaitingResume: boolean;
}

/** An entry that will not run again: its script hears of it through on_result. */
const FINISHED: QueueEntry['status'][] = ['done', 'failed', 'cancelled'];

/** Told each finished entry's result. Returning a promise: whether the result reached the script that registered it. */
export type QueueResultHandler = (result: QueueResult) => void | Promise<boolean>;

export interface QueueResult {
  key: string;
  /** The context the entry was enqueued with. */
  context: unknown;
  /** Cancelled: someone took it out of the queue before it ran (or after it failed), so its script can put it back. */
  status: 'done' | 'failed' | 'cancelled';
  result?: unknown;
  error?: string;
  /** Failed: the HTTP status the call got, if it got one (null otherwise), so the script can act on what it meant. */
  httpStatus?: number | null;
}

export const DEFAULT_QUEUE_CONFIG: QueueConfig = {
  concurrency: 1,
  minIntervalMs: 5_000,
  jitterMs: 3_000,
  retry: { statuses: [429, 502, 503, 504], codes: [], maxAttempts: 4, baseDelayMs: 30_000, maxDelayMs: 600_000 },
};

export type QueueTarget = (input: unknown, context: { idempotencyKey: string }) => Promise<unknown>;

/**
 * How many queue jobs run at once across every queue in the app (App Settings, "Queue jobs at once"). A job holds its
 * slot from its call until its result has been handled by the script that registered for it, so a slow handler holds
 * back the next call rather than results piling up behind it. The limit is read as each slot is taken.
 */
export class Semaphore {
  private taken = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: () => number) {}

  async take(): Promise<() => void> {
    if (this.taken < this.limit()) this.taken += 1;
    // Its slot is counted as it is handed over (release).
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    return () => this.release();
  }

  private release(): void {
    this.taken -= 1;
    while (this.waiting.length && this.taken < this.limit()) {
      this.taken += 1;
      this.waiting.shift()!();
    }
  }
}

export class DurableQueue {
  private state: QueueState = { entries: [], paused: false, pauseReason: null, awaitingResume: false };
  /** Resolving false (if it returns a promise): the result never reached the script, so it is kept for the next handler. */
  private handler: QueueResultHandler | null = null;
  /** Told as each entry's call starts (`onStart`): what a document shows as being done, rather than waiting. */
  private startHandler: ((started: { key: string; context: unknown }) => void) | null = null;
  private lastStartedAt: number | null = null;
  private wake: AbortController | null = null;
  private loops = 0;
  private detached = false;
  /** Results handed to the handler that its script hasn't finished with yet. */
  private handing = 0;
  /** Told when a result's script is done with it (`onHandedOver`): whether the queue has work may have changed. */
  private handedOver: (() => void) | null = null;
  /**
   * Collecting (`collect`): each result is kept, in the spool when it is done, for its script to take with the others
   * (`unhandled`, `handled`), and `collected` is told as each entry finishes.
   */
  private collected: (() => void) | null = null;
  private target: QueueTarget;
  private spool: (idempotencyKey: string, result: unknown) => Promise<void>;

  constructor(private readonly deps: {
    id: string;
    config: QueueConfig;
    clock: Clock;
    random: Random;
    emit: AutomationEmit;
    createId(): string;
    target: QueueTarget;
    /** Shared by every queue: a job runs once it has a slot. */
    slots: Semaphore;
    /** When a site that couldn't be reached may be tried again (network.ts). */
    network: { ready(url: string): Promise<void> };
    /** Keeps a collected result, as JSON, by its entry's idempotency key (queueSpool.ts). */
    spool: (idempotencyKey: string, result: unknown) => Promise<void>;
    /** Its settings as its block has them now, read as they're used, so an edit applies at once; `config` without it. */
    settings?: () => QueueConfig;
  }) {
    this.target = deps.target;
    this.spool = deps.spool;
    this.settings = deps.settings ?? null;
  }

  private settings: (() => QueueConfig) | null;

  private config(): QueueConfig {
    return this.settings?.() ?? this.deps.config;
  }

  getState(): QueueState {
    return structuredClone(this.state);
  }

  /**
   * What the document saves in the queue block: everything except entries
   * that are finished or cancelled and were delivered as such.
   */
  savedState(): QueueState {
    const state = this.getState();
    return {
      ...state,
      entries: state.entries.filter((entry) => !(entry.delivered && FINISHED.includes(entry.status))),
    };
  }

  /** Restores entries saved in the document. Interrupted work is re-queued but waits for resume(). */
  restore(state: QueueState): void {
    const entries = state.entries.map((entry) => (entry.status === 'running' ? { ...entry, status: 'queued' as const, waitingFor: null } : { ...entry, waitingFor: null }));
    const pending = entries.some((entry) => entry.status === 'queued' || entry.status === 'waiting-retry');
    this.state = { entries, paused: state.paused, pauseReason: state.pauseReason, pauseMessage: state.pauseMessage ?? null, awaitingResume: pending };
  }

  /**
   * The document was opened again from its file while this queue was still in memory: the queue is what the file
   * saved. A saved entry this queue still holds (same idempotency key) keeps how far it got, such as a call that
   * finished while the file was closed; entries the file never saved go, with the rest of the changes not saved. Its
   * settings are the file's too, as the queue block has them now.
   */
  reopen(saved: QueueState | null, config: QueueConfig): void {
    this.deps.config = config;
    const progressed = new Map(this.state.entries.map((entry) => [entry.idempotencyKey, entry]));
    this.restore(saved ?? { entries: [], paused: false, pauseReason: null, awaitingResume: false });
    this.state.entries = this.state.entries.map((entry) => progressed.get(entry.idempotencyKey) ?? entry);
  }

  /** `delayMs` holds the entry back, such as a status check that backs off while a report is still pending. */
  enqueue(key: string, input: unknown, options: { delayMs?: number; context?: unknown; label?: string } = {}): { added: boolean } {
    const existing = this.state.entries.find((entry) => entry.key === key);
    if (existing && ['queued', 'running', 'waiting-retry'].includes(existing.status)) return { added: false };
    const entry: QueueEntry = {
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.label ? { label: options.label } : {}),
      key, input, idempotencyKey: this.deps.createId(), status: 'queued', attempts: 0, lastError: null, result: null, nextAttemptAt: options.delayMs ? this.deps.clock.now() + options.delayMs : null, delivered: false, updatedAt: this.deps.clock.now(),
    };
    this.state.entries = [...this.state.entries.filter((candidate) => candidate.key !== key), entry];
    this.deps.emit('queue', `${this.deps.id}: enqueued ${key}`);
    this.pump();
    return { added: true };
  }

  status(key: string): QueueEntry | null {
    const entry = this.state.entries.find((candidate) => candidate.key === key);
    return entry ? structuredClone(entry) : null;
  }

  list(): QueueEntry[] {
    return structuredClone(this.state.entries);
  }

  /**
   * Stops the queue's work: every entry waiting its turn (or to retry) is cancelled, and a pause goes with them, as
   * nothing is left to hold. A call already sent finishes, and its result is delivered; failed entries stay, to retry
   * or dismiss.
   */
  stop(): void {
    const waiting = new Set(this.state.entries.filter((entry) => entry.status === 'queued' || entry.status === 'waiting-retry').map((entry) => entry.key));
    // Stopped first, all of it, and then told: whatever a handler does with the news, nothing waiting is left to run.
    for (const key of waiting) this.update(key, (entry) => ({ ...entry, status: 'cancelled', delivered: false }));
    this.state.paused = false;
    this.state.pauseReason = null;
    this.state.pauseMessage = null;
    this.state.awaitingResume = false;
    this.deps.emit('queue', `${this.deps.id}: stopped, ${waiting.size} cancelled`);
    for (const entry of this.state.entries.filter((candidate) => waiting.has(candidate.key))) void this.deliver(entry);
    this.collected?.();
  }

  /** Cancels an entry waiting its turn, or dismisses a failed one. */
  cancel(key: string): void {
    const before = this.state.entries.find((entry) => entry.key === key)?.status;
    const cancelled = this.update(key, (entry) => (['queued', 'waiting-retry', 'failed'].includes(entry.status) ? { ...entry, status: 'cancelled', delivered: false } : entry));
    if (cancelled && before !== 'cancelled' && cancelled.status === 'cancelled') {
      this.deps.emit('queue', `${this.deps.id}: ${before === 'failed' ? 'dismissed' : 'cancelled'} ${key}`);
      void this.deliver(cancelled);
      this.collected?.();
    }
  }

  /**
   * Runs an entry next: first in line, ready now. While the queue is paused (or waits to be resumed), it runs on its
   * own now, and the rest stay paused.
   */
  runNext(key: string): void {
    const entry = this.state.entries.find((candidate) => candidate.key === key);
    if (!entry || (entry.status !== 'queued' && entry.status !== 'waiting-retry')) return;
    this.state.entries = [{ ...entry, status: 'queued', nextAttemptAt: null }, ...this.state.entries.filter((candidate) => candidate !== entry)];
    this.deps.emit('queue', `${this.deps.id}: ${key} runs next`);
    if (this.blocked() && !this.detached) void this.run(key, true);
    else this.pump();
  }

  retry(key: string): void {
    this.update(key, (entry) => (entry.status === 'failed' ? { ...entry, status: 'queued', attempts: 0, lastError: null, nextAttemptAt: null } : entry));
    this.pump();
  }

  pause(reason = 'paused', message: string | null = null): void {
    this.state.paused = true;
    this.state.pauseReason = reason;
    this.state.pauseMessage = message;
    this.deps.emit('queue', `${this.deps.id}: paused (${message ?? reason})`);
  }

  resume(): void {
    this.state.paused = false;
    this.state.pauseReason = null;
    this.state.pauseMessage = null;
    this.state.awaitingResume = false;
    this.deps.emit('queue', `${this.deps.id}: resumed`);
    this.pump();
  }

  onStart(handler: (started: { key: string; context: unknown }) => void): void {
    this.startHandler = handler;
  }

  onHandedOver(listener: () => void): void {
    this.handedOver = listener;
  }

  onResult(handler: QueueResultHandler): void {
    this.collected = null;
    this.handler = handler;
    for (const entry of this.state.entries.filter((candidate) => !candidate.delivered && FINISHED.includes(candidate.status))) {
      void this.deliver(entry);
    }
  }

  /**
   * Its script takes its results together with other queues' (`on_drained`): each is kept, a done one's in the spool,
   * not handed over, and `collected` is told as each entry finishes. Calls then run without waiting on any script.
   */
  collect(collected: () => void): void {
    this.handler = null;
    this.collected = collected;
    collected();
  }

  /** Finished results its script hasn't taken yet. */
  unhandled(): QueueEntry[] {
    return structuredClone(this.state.entries.filter((entry) => !entry.delivered && FINISHED.includes(entry.status)));
  }

  /** Its script took these results (by idempotency key): they're done with. */
  handled(idempotencyKeys: string[]): void {
    const taken = new Set(idempotencyKeys);
    this.state.entries = this.state.entries.map((entry) => (taken.has(entry.idempotencyKey) && FINISHED.includes(entry.status) ? { ...entry, delivered: true, updatedAt: this.deps.clock.now() } : entry));
    this.handedOver?.();
  }

  /**
   * Background work left: an entry to run or retry (not while paused or waiting for Resume, when nothing comes until the
   * user acts), or a result its script hasn't finished with.
   */
  hasWork(): boolean {
    return this.handing > 0 || !this.isIdle() || this.holdsResults();
  }

  /** A result its script hasn't had yet, with a handler there to give it to: the document still has it to deal with. */
  private holdsResults(): boolean {
    // A paused queue's collected results wait for the user, as its entries do: drained, they'd have been processed.
    if (this.collected !== null && this.state.paused) return false;
    return (this.handler !== null || this.collected !== null) && this.state.entries.some((entry) => !entry.delivered && FINISHED.includes(entry.status));
  }

  /** True when no entry is queued, running, or waiting to retry, or the queue is paused. */
  isIdle(): boolean {
    return this.state.paused || this.state.awaitingResume
      || !this.state.entries.some((entry) => ['queued', 'running', 'waiting-retry'].includes(entry.status));
  }

  private pump(): void {
    this.wake?.abort();
    // The loops missing, counted first: one that finds nothing ends at once, and is not started again here.
    for (let missing = this.config().concurrency - this.loops; missing > 0; missing -= 1) {
      this.loops += 1;
      void this.loop();
    }
  }

  /**
   * The document was unloaded: start nothing new. A call already sent still
   * finishes, and its result is kept until the document reopens and a handler
   * is registered again.
   */
  detach(): void {
    this.detached = true;
    this.handler = null;
    this.startHandler = null;
    this.handedOver = null;
    this.collected = null;
    this.wake?.abort();
  }

  /** The document reopened: calls go to its target again, after the user resumes, and collected results to its spool. */
  attach(target: QueueTarget, spool: (idempotencyKey: string, result: unknown) => Promise<void>, settings: (() => QueueConfig) | null = null): void {
    this.target = target;
    this.spool = spool;
    this.settings = settings;
    this.detached = false;
    if (this.state.entries.some((entry) => entry.status === 'queued' || entry.status === 'waiting-retry')) this.state.awaitingResume = true;
  }

  private blocked(): boolean {
    return this.detached || this.state.paused || this.state.awaitingResume;
  }

  private nextEligible(): QueueEntry | null {
    const now = this.deps.clock.now();
    return this.state.entries.find((entry) => (entry.status === 'queued' || entry.status === 'waiting-retry') && !entry.waitingFor && (entry.nextAttemptAt ?? 0) <= now) ?? null;
  }

  /**
   * One of the queue's `concurrency` loops, taking entries in turn. It counts itself out as it ends, at once: a loop
   * that finds nothing to run ends before the next entry is enqueued (several are, together), which then starts another.
   */
  private async loop(): Promise<void> {
    try {
      while (!this.blocked()) {
        const entry = this.nextEligible();
        if (!entry) {
          // Entries held back until a later time: retries, and entries enqueued with a delay.
          const retryTimes = this.state.entries.filter((candidate) => candidate.nextAttemptAt !== null && (candidate.status === 'waiting-retry' || candidate.status === 'queued')).map((candidate) => candidate.nextAttemptAt ?? 0);
          if (!retryTimes.length) return;
          this.wake = new AbortController();
          await this.deps.clock.sleep(Math.max(0, Math.min(...retryTimes) - this.deps.clock.now()), this.wake.signal).catch(() => undefined);
          continue;
        }
        if (this.lastStartedAt !== null) {
          const wait = this.lastStartedAt + this.config().minIntervalMs + randomBetween(this.deps.random, 0, this.config().jitterMs) - this.deps.clock.now();
          if (wait > 0) await this.deps.clock.sleep(wait);
          if (this.blocked()) return;
        }
        await this.run(entry.key);
      }
    } finally {
      this.loops -= 1;
    }
  }

  /**
   * An entry's job: its call, once it has a slot, and its result handled. Gone meanwhile, or the queue paused (unless
   * the user asked for this entry now: runNext), it isn't called.
   */
  private async run(key: string, asked = false): Promise<void> {
    const release = await this.deps.slots.take();
    try {
      const current = this.state.entries.find((candidate) => candidate.key === key);
      if ((!asked && this.blocked()) || (current?.status !== 'queued' && current?.status !== 'waiting-retry')) return;
      await this.attempt(key);
    } finally {
      release();
    }
  }

  /** Resolves once its result, if it has one now, has been handled. */
  private async attempt(key: string): Promise<void> {
    const entry = this.update(key, (current) => ({ ...current, status: 'running', attempts: current.attempts + 1, nextAttemptAt: null }));
    if (!entry) return;
    this.lastStartedAt = this.deps.clock.now();
    this.deps.emit('queue', `${this.deps.id}: run ${key} (attempt ${entry.attempts})`);
    this.startHandler?.({ key, context: entry.context ?? null });
    try {
      const result = await this.target(entry.input, { idempotencyKey: entry.idempotencyKey });
      if (this.collected) {
        // Kept for its script, which takes it with the rest: the slot goes to the next call at once.
        await this.spool(entry.idempotencyKey, result);
        this.update(key, (current) => ({ ...current, status: 'done', result: null, spooled: true, lastError: null }));
        this.deps.emit('queue', `${this.deps.id}: done ${key} (kept)`);
        this.collected?.();
        return;
      }
      const done = this.update(key, (current) => ({ ...current, status: 'done', result, lastError: null }));
      if (done) await this.deliver(done);
    } catch (error) {
      const code = errorCode(error);
      const status = errorStatus(error);
      if (code === 'not_authenticated' || code === 'not_authorized' || code === 'no_profile') {
        // Needs the user (sign in again, review the document's access, or choose a browser profile); keep the entry and
        // wait.
        this.update(key, (current) => ({ ...current, status: 'queued', attempts: current.attempts - 1, lastError: errorMessage(error) }));
        this.pause(code);
        return;
      }
      if (code === 'unreachable') {
        // Offline, or the site couldn't be reached: it waits for the site, an attempt not spent, and its slot free.
        const origin = error instanceof WebAutomationError && error.origin ? error.origin : '';
        this.update(key, (current) => ({ ...current, status: 'waiting-retry', attempts: current.attempts - 1, lastError: errorMessage(error), waitingFor: origin }));
        this.deps.emit('queue', `${this.deps.id}: ${key} waits (${errorMessage(error)})`);
        void this.deps.network.ready(origin).then(() => {
          this.update(key, (current) => (current.waitingFor === origin ? { ...current, waitingFor: null } : current));
          this.pump();
        });
        return;
      }
      const action = errorAction(error);
      if (action === 'pause') {
        // The service's response says to wait for the user (such as quota run out): the entry waits its turn again, and
        // so does every other, rather than each failing the same way.
        this.update(key, (current) => ({ ...current, status: 'queued', attempts: current.attempts - 1, lastError: errorMessage(error) }));
        this.pause('response', errorMessage(error));
        return;
      }
      const retry = this.config().retry;
      // The service's rule says, when one matched; else the queue's own statuses and codes to retry.
      const retryable = action ? action === 'retry' : (status !== undefined && retry.statuses.includes(status)) || retry.codes.includes(code);
      if (retryable && entry.attempts < retry.maxAttempts) {
        const delay = Math.min(retry.baseDelayMs * 2 ** (entry.attempts - 1), retry.maxDelayMs) + randomBetween(this.deps.random, 0, this.config().jitterMs);
        this.update(key, (current) => ({ ...current, status: 'waiting-retry', lastError: errorMessage(error), nextAttemptAt: this.deps.clock.now() + delay }));
        this.deps.emit('queue', `${this.deps.id}: retry ${key} in ${(delay / 1000).toFixed(0)}s (${errorMessage(error)})`);
        return;
      }
      const failed = this.update(key, (current) => ({ ...current, status: 'failed', lastError: errorMessage(error), lastStatus: status ?? null }));
      if (failed && this.collected) {
        this.deps.emit('queue', `${this.deps.id}: failed ${key} (${failed.lastError ?? 'Failed.'})`);
        this.collected();
      } else if (failed) await this.deliver(failed);
    }
  }

  /** Resolves once the handler has handled it (its script has run). */
  private async deliver(entry: QueueEntry): Promise<void> {
    const handler = this.handler;
    if (!handler || !FINISHED.includes(entry.status)) return;
    this.update(entry.key, (current) => ({ ...current, delivered: true }));
    this.handing += 1;
    try {
      this.deps.emit('queue', `${this.deps.id}: ${entry.status} ${entry.key}${entry.status === 'failed' ? ` (${entry.lastError ?? 'Failed.'})` : ''}`);
      const base = { key: entry.key, context: entry.context ?? null };
      const handed = handler(entry.status === 'done'
        ? { ...base, status: 'done', result: entry.result }
        : entry.status === 'failed'
          ? { ...base, status: 'failed', error: entry.lastError ?? 'Failed.', httpStatus: entry.lastStatus ?? null }
          : { ...base, status: 'cancelled' });
      if (!handed) return;
      const ran = await handed;
      if (!ran) {
        const kept = this.update(entry.key, (current) => (current.idempotencyKey === entry.idempotencyKey ? { ...current, delivered: false } : current));
        // A handler registered meanwhile (the document's load script ran again) didn't get it when it registered, since it
        // was out being handed over: it gets it now.
        if (kept?.idempotencyKey === entry.idempotencyKey && !kept.delivered && this.handler && this.handler !== handler) void this.deliver(kept);
      }
    } finally {
      this.handing -= 1;
      this.handedOver?.();
    }
  }

  private update(key: string, change: (entry: QueueEntry) => QueueEntry): QueueEntry | null {
    let updated: QueueEntry | null = null;
    this.state.entries = this.state.entries.map((entry) => {
      if (entry.key !== key) return entry;
      updated = { ...change(entry), updatedAt: this.deps.clock.now() };
      return updated;
    });
    return updated;
  }
}
