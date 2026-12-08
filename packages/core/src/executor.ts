/**
 * The PULSE executor: the low-level primitive that runs one async function
 * with a timeout, an internal AbortSignal, and an optional external
 * cancellation signal.
 *
 * The executor does NOT queue, schedule, or apply retry policies. It runs
 * exactly one attempt of one operation. It is composed into the higher-level
 * `pulse.run` pipeline in a later step.
 *
 * Invariants enforced here:
 *   1. The returned promise settles exactly once. Timeout-vs-completion and
 *      cancellation-vs-completion races are absorbed, not thrown.
 *   2. The signal handed to `fn` is aborted when and only when the operation
 *      is cancelled or times out — never after successful completion.
 *   3. Every timer and every external listener is removed on every exit path.
 *   4. A pre-aborted external signal causes the executor to reject without
 *      invoking `fn` — pre-aborted operations must have no side effects.
 */

import { PulseCancelledError, PulseTimeoutError } from './errors.js';

/**
 * The context object passed to every operation function. Deliberately
 * minimal: every field here is one the caller cannot compute themselves
 * inside `fn`.
 */
export interface OperationContext {
  /** Aborts on external cancellation, timeout, or shutdown. */
  readonly signal: AbortSignal;
  /** Unique identifier for this operation (provided by the caller). */
  readonly id: string;
  /** 1-based attempt counter. Always 1 until retry policies land in Phase 2. */
  readonly attempt: number;
}

export type OperationFn<T> = (context: OperationContext) => Promise<T>;

export interface ExecuteOptions {
  readonly id: string;
  readonly timeout?: number;
  readonly signal?: AbortSignal;
  readonly attempt?: number;
}

export async function execute<T>(
  fn: OperationFn<T>,
  options: ExecuteOptions,
): Promise<T> {
  // A pre-aborted external signal means "do not run" — reject without
  // invoking fn, so the operation has no side effects.
  if (options.signal?.aborted === true) {
    throw new PulseCancelledError(options.signal.reason);
  }

  const operationController = new AbortController();

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    function cleanup(): void {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
      if (options.signal !== undefined) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    }

    function settleWith(action: () => void): void {
      if (settled) return;
      settled = true;
      cleanup();
      action();
    }

    function onExternalAbort(): void {
      const reason = options.signal?.reason;
      settleWith(() => {
        // Abort first so the operation's own signal listeners fire
        // synchronously, then reject the outer promise.
        operationController.abort(reason);
        reject(new PulseCancelledError(reason));
      });
    }

    if (options.signal !== undefined) {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    if (
      options.timeout !== undefined &&
      Number.isFinite(options.timeout) &&
      options.timeout > 0
    ) {
      const timeoutMs = options.timeout;
      timeoutHandle = setTimeout(() => {
        settleWith(() => {
          const err = new PulseTimeoutError(timeoutMs);
          operationController.abort(err);
          reject(err);
        });
      }, timeoutMs);
    }

    const context: OperationContext = Object.freeze({
      signal: operationController.signal,
      id: options.id,
      attempt: options.attempt ?? 1,
    });

    let fnPromise: Promise<T>;
    try {
      fnPromise = Promise.resolve(fn(context));
    } catch (syncErr) {
      settleWith(() => reject(syncErr));
      return;
    }

    fnPromise.then(
      (value) => settleWith(() => resolve(value)),
      (err) => settleWith(() => reject(err)),
    );
  });
}