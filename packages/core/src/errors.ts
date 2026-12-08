/**
 * PULSE error hierarchy.
 *
 * Every error thrown by PULSE is an instance of `PulseError`, carrying a
 * stable `code` field for programmatic identification. This lets callers
 * distinguish PULSE-specific failures (timeouts, cancellation, queue
 * overflow, shutdown) from errors thrown by their own operation functions.
 *
 * Design notes:
 * - `PulseError` fixes the prototype chain via `new.target.prototype` so
 *   subclass `instanceof` works correctly across the module boundary.
 * - Specific subclasses carry only the fields a caller can actually use —
 *   no speculative metadata.
 * - `PulseCancelledError` preserves the abort reason as `Error.cause` so
 *   the original cause survives the wrapping.
 */

export class PulseError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PulseError';
    this.code = code;
    // Fix the prototype chain: `super(message, options)` may reset `this`
    // to a plain Error whose prototype is Error.prototype, not the subclass.
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class PulseTimeoutError extends PulseError {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super('PULSE_TIMEOUT', `Operation timed out after ${timeoutMs}ms`);
    this.name = 'PulseTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

export class PulseCancelledError extends PulseError {
  constructor(reason?: unknown) {
    super(
      'PULSE_CANCELLED',
      'Operation was cancelled',
      reason !== undefined ? { cause: reason } : undefined,
    );
    this.name = 'PulseCancelledError';
  }
}

export class PulseQueueFullError extends PulseError {
  readonly maxQueueSize: number;
  readonly currentSize: number;

  constructor(maxQueueSize: number, currentSize: number) {
    super(
      'PULSE_QUEUE_FULL',
      `Queue is full (${currentSize}/${maxQueueSize})`,
    );
    this.name = 'PulseQueueFullError';
    this.maxQueueSize = maxQueueSize;
    this.currentSize = currentSize;
  }
}

export class PulseShutdownError extends PulseError {
  constructor() {
    super('PULSE_SHUTDOWN', 'PULSE instance has been shut down');
    this.name = 'PulseShutdownError';
  }
}

export class PulseConfigError extends PulseError {
  readonly option: string;

  constructor(option: string, message: string) {
    super('PULSE_CONFIG', `Invalid configuration "${option}": ${message}`);
    this.name = 'PulseConfigError';
    this.option = option;
  }
}