/**
 * PULSE — public API.
 *
 * The core engine is under construction in Phase 1. What is exported here
 * is the currently-stable subset: the error hierarchy, the operation
 * lifecycle, and the operation context types. Engine modules (scheduler,
 * queue, factory) will be added incrementally, each gated by tests, and
 * exported only once their behavior is fully settled.
 */

export {
  PulseCancelledError,
  PulseConfigError,
  PulseError,
  PulseQueueFullError,
  PulseShutdownError,
  PulseTimeoutError,
} from './errors.js';

export type { OperationState } from './lifecycle.js';

export {
  assertTransition,
  canTransition,
  isTerminal,
  legalTransitionsFrom,
} from './lifecycle.js';

export type { OperationContext, OperationFn } from './executor.js';