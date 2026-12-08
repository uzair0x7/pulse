/**
 * PULSE public factory: the entry point users import.
 *
 * This module is a thin orchestration layer over the Scheduler. Its
 * responsibilities are exactly three:
 *   1. Apply and document defaults.
 *   2. Map the public option surface (RunOptions.name) onto the internal
 *      scheduler surface (SubmitOptions.id).
 *   3. Expose state via getters.
 *
 * It deliberately owns no execution logic. Every scheduling, cancellation,
 * timeout, and priority behavior is delegated to Scheduler, which is
 * separately tested.
 *
 * The returned Pulse object is built from closures (not a class) so that
 * `.run` remains callable when destructured: `const { run } = pulse`. It is
 * frozen so consumers cannot monkey-patch method behavior.
 */

import type { OperationFn } from './executor.js';
import { Scheduler } from './scheduler.js';
import type { Priority } from './queue.js';

/**
 * Configuration for `createPulse()`. Both fields are optional and default
 * to safe, bounded values — see DEFAULT_CONCURRENCY and DEFAULT_MAX_QUEUE_SIZE.
 */
export interface PulseConfig {
  /**
   * Maximum number of operations running concurrently. Must be a positive
   * integer. Defaults to 5.
   */
  readonly concurrency?: number;

  /**
   * Maximum number of operations waiting in the queue. Must be a positive
   * integer. Enqueueing past this limit rejects with PulseQueueFullError.
   * Defaults to 100.
   */
  readonly maxQueueSize?: number;
}

/**
 * Options for a single `pulse.run()` call.
 */
export interface RunOptions {
  /**
   * Human-readable identifier for the operation. Visible in `OperationContext.id`
   * passed to the operation function. For Phase 1 this IS the operation id;
   * uniqueness is the caller's responsibility. Retry and deduplication
   * features (Phases 2+) will treat `name` as the deduplication key, so a
   * stable, meaningful name is recommended for operations you may want to
   * deduplicate later.
   */
  readonly name?: string;

  /** External cancellation signal. Aborting it cancels the operation. */
  readonly signal?: AbortSignal;

  /** Wall-clock execution budget in milliseconds. */
  readonly timeout?: number;

  /**
   * Scheduling priority. Higher priority operations run first when
   * execution slots are limited. Defaults to 'normal'.
   */
  readonly priority?: Priority;
}

/**
 * Snapshot of scheduler state at the moment `pulse.stats` is read. A fresh
 * object is returned each access; mutating it does not affect the scheduler.
 */
export interface PulseStats {
  readonly active: number;
  readonly pending: number;
  readonly maxConcurrency: number;
  readonly maxQueueSize: number;
}

/**
 * A PULSE runtime instance. Create one per application (or per isolated
 * execution domain) via `createPulse()`.
 */
export interface Pulse {
  /**
   * Executes `fn` under the runtime's concurrency, priority, timeout, and
   * cancellation policies. Resolves with `fn`'s return value; rejects with
   * whatever `fn` threw, or with a PulseError subclass for runtime-level
   * failures (timeout, cancellation, queue overflow, pre-aborted signal).
   *
   * The signal passed to `fn` inside `OperationContext` aborts on timeout
   * and external cancellation. Your function should honor it (e.g. pass it
   * to fetch).
   */
  run<T>(fn: OperationFn<T>, options?: RunOptions): Promise<T>;

  /** Number of operations currently executing. */
  readonly activeCount: number;

  /** Number of operations waiting in the queue. */
  readonly pendingCount: number;

  /** Full state snapshot. */
  readonly stats: PulseStats;
}

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_MAX_QUEUE_SIZE = 100;

/**
 * Creates a PULSE runtime instance.
 *
 * @example
 * ```ts
 * const pulse = createPulse({ concurrency: 5, maxQueueSize: 100 });
 *
 * const result = await pulse.run(
 *   async ({ signal }) => {
 *     const response = await fetch('/api/products', { signal });
 *     if (!response.ok) throw new Error('Request failed');
 *     return response.json();
 *   },
 *   { name: 'fetch-products', timeout: 10_000, priority: 'high' },
 * );
 * ```
 */
export function createPulse(config: PulseConfig = {}): Pulse {
  const concurrency = config.concurrency ?? DEFAULT_CONCURRENCY;
  const maxQueueSize = config.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;

  // Scheduler validates both options and throws PulseConfigError with the
  // option name on failure. We deliberately do not duplicate validation here
  // — one source of truth for the constraint.
  const scheduler = new Scheduler({ concurrency, maxQueueSize });

  return Object.freeze({
    run<T>(fn: OperationFn<T>, options: RunOptions = {}): Promise<T> {
      // Conditional spreads, not object-literal assignment, because
      // SubmitOptions uses exactOptionalPropertyTypes: passing `id: undefined`
      // explicitly is a type error, but a missing key is fine.
      return scheduler.submit(fn, {
        ...(options.name !== undefined && { id: options.name }),
        ...(options.timeout !== undefined && { timeout: options.timeout }),
        ...(options.signal !== undefined && { signal: options.signal }),
        ...(options.priority !== undefined && { priority: options.priority }),
      });
    },
    get activeCount(): number {
      return scheduler.activeCount;
    },
    get pendingCount(): number {
      return scheduler.pendingCount;
    },
    get stats(): PulseStats {
      return scheduler.stats;
    },
  });
}