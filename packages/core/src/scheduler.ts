/**
 * The PULSE scheduler: pulls operations from the queue and dispatches them
 * through the executor, enforcing a concurrency limit and priority ordering.
 *
 * Invariants:
 *   1. Active count never exceeds `concurrency`.
 *   2. `fn` is never invoked for an operation whose signal was already
 *      aborted at submit time, or that was cancelled while queued.
 *   3. Every submitted promise settles exactly once. The executor
 *      guarantees this for running operations; the scheduler guarantees it
 *      for operations cancelled while queued.
 *   4. Slot release always triggers a pump. If the queue is non-empty and
 *      capacity is available, the next-highest-priority job starts.
 *
 * NOT in this module, by design:
 *   - Fair scheduling across priority levels (Phase 3)
 *   - Graceful shutdown / drain semantics (Phase 3)
 *   - Retries, deduplication, circuit breakers, lanes (Phases 2-3)
 */

import { PulseCancelledError, PulseConfigError } from './errors.js';
import {
  execute,
  type ExecuteOptions,
  type OperationContext,
  type OperationFn,
} from './executor.js';
import { OperationQueue, type Priority } from './queue.js';

export interface SchedulerOptions {
  readonly concurrency: number;
  readonly maxQueueSize: number;
}

export interface SubmitOptions {
  readonly id?: string;
  readonly timeout?: number;
  readonly signal?: AbortSignal;
  readonly priority?: Priority;
}

export interface SchedulerStats {
  readonly active: number;
  readonly pending: number;
  readonly maxConcurrency: number;
  readonly maxQueueSize: number;
}

type JobState = 'queued' | 'running' | 'settled';

/** Erased-fn type: the queue holds jobs of heterogeneous T at runtime. */
type AnyFn = (context: OperationContext) => Promise<unknown>;

interface Job {
  readonly id: string;
  readonly fn: AnyFn;
  readonly priority: Priority;
  readonly timeout: number | undefined;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  state: JobState;
  queuedAbortListener: (() => void) | undefined;
}

export class Scheduler {
  private readonly concurrency: number;
  private readonly queue: OperationQueue<Job>;
  private activeCountValue = 0;
  private idCounter = 0;

  constructor(options: SchedulerOptions) {
    if (!Number.isInteger(options.concurrency) || options.concurrency <= 0) {
      throw new PulseConfigError(
        'concurrency',
        `must be a positive integer, received ${String(options.concurrency)}`,
      );
    }
    if (!Number.isInteger(options.maxQueueSize) || options.maxQueueSize <= 0) {
      throw new PulseConfigError(
        'maxQueueSize',
        `must be a positive integer, received ${String(options.maxQueueSize)}`,
      );
    }
    this.concurrency = options.concurrency;
    this.queue = new OperationQueue<Job>(options.maxQueueSize);
  }

  submit<T>(fn: OperationFn<T>, options: SubmitOptions = {}): Promise<T> {
    const id = options.id ?? this.nextId();
    const priority = options.priority ?? 'normal';

    // Pre-aborted signal: reject immediately, do not enqueue. A pre-aborted
    // operation must have no side effects, and must not consume queue
    // capacity or a concurrency slot.
    if (options.signal?.aborted === true) {
      return Promise.reject(new PulseCancelledError(options.signal.reason));
    }

    return new Promise<T>((resolve, reject) => {
      const job: Job = {
        id,
        fn: fn as AnyFn,
        priority,
        timeout: options.timeout,
        signal: options.signal,
        resolve: resolve as (value: unknown) => void,
        reject,
        state: 'queued',
        queuedAbortListener: undefined,
      };

      // Attach the queued-cancel listener. It removes the job from the
      // queue and rejects, but only if the job is still in the 'queued'
      // state. If `run()` has already started the job, the executor's own
      // listener takes over and this one becomes a no-op.
      if (options.signal !== undefined) {
        const signal = options.signal;
        const onQueuedAbort = (): void => {
          if (job.state !== 'queued') return;
          job.state = 'settled';
          this.queue.remove((j) => j === job);
          reject(new PulseCancelledError(signal.reason));
          // No pump: no slot was consumed.
        };
        signal.addEventListener('abort', onQueuedAbort, { once: true });
        job.queuedAbortListener = onQueuedAbort;
      }

      try {
        this.queue.enqueue(job, priority);
      } catch (err) {
        // Enqueue can only throw for overflow or invalid priority. Either
        // way the job never entered the queue — detach the abort listener
        // to prevent a leak, and reject.
        if (job.queuedAbortListener !== undefined && job.signal !== undefined) {
          job.signal.removeEventListener('abort', job.queuedAbortListener);
          job.queuedAbortListener = undefined;
        }
        job.state = 'settled';
        reject(err);
        return;
      }

      this.pump();
    });
  }

  get activeCount(): number {
    return this.activeCountValue;
  }

  get pendingCount(): number {
    return this.queue.size;
  }

  get stats(): SchedulerStats {
    return {
      active: this.activeCountValue,
      pending: this.queue.size,
      maxConcurrency: this.concurrency,
      maxQueueSize: this.queue.capacity,
    };
  }

  private pump(): void {
    while (this.activeCountValue < this.concurrency) {
      const job = this.queue.dequeue();
      if (job === undefined) return;
      this.run(job);
    }
  }

  private run(job: Job): void {
    if (job.state !== 'queued') return; // defensive — should never happen
    job.state = 'running';
    this.activeCountValue++;

    // Hand cancellation responsibility to the executor: detach our
    // queued listener so it cannot fire twice. From this line forward,
    // the executor's own abort listener is the single handler.
    if (job.queuedAbortListener !== undefined && job.signal !== undefined) {
      job.signal.removeEventListener('abort', job.queuedAbortListener);
      job.queuedAbortListener = undefined;
    }

    // Build ExecuteOptions in a single shot — `readonly` fields on the
    // interface forbid post-construction assignment. Conditional spreads
    // only include the key when the value is defined, which is required
    // by `exactOptionalPropertyTypes`.
    const execOpts: ExecuteOptions = {
      id: job.id,
      ...(job.timeout !== undefined && { timeout: job.timeout }),
      ...(job.signal !== undefined && { signal: job.signal }),
    };

    execute(job.fn, execOpts).then(
      (value) => this.settle(job, () => job.resolve(value)),
      (err) => this.settle(job, () => job.reject(err)),
    );
  }

  private settle(job: Job, action: () => void): void {
    job.state = 'settled';
    this.activeCountValue--;
    action();
    this.pump();
  }

  private nextId(): string {
    return `pulse-${++this.idCounter}`;
  }
}