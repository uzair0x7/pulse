/**
 * PULSE — public API.
 *
 * The core engine is under construction in Phase 1. What is exported here
 * is the currently-stable subset: the error hierarchy and the operation
 * lifecycle. Engine modules (executor, queue, scheduler, factory) will be
 * added incrementally, each gated by tests, and exported only once their
 * behavior is fully settled.
 *
 * The Phase 0 verification exports (`PULSE_VERSION`, `pulseReady`) have
 * been removed — they served their purpose.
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