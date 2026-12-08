/**
 * PULSE — public API.
 *
 * This is the entire user-facing surface of Phase 1. What is deliberately
 * NOT exported here (and why):
 *
 *   - `OperationQueue`, `Scheduler`, `execute` — internal engine modules.
 *     Users interact through `createPulse().run()`. Exposing internals would
 *     commit us to their stability, which is unnecessary.
 *   - `assertTransition`, `canTransition`, `isTerminal`, `legalTransitionsFrom`
 *     — the lifecycle state machine is an engine implementation detail used
 *     internally from Phase 2 onward. Not user-facing.
 *
 * Adding an export is a non-breaking change; removing one is not. When a
 * concrete need emerges for any of the internals above, we add the export.
 * We do not add them speculatively.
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

export type { OperationContext, OperationFn } from './executor.js';

export type { Priority } from './queue.js';

export { createPulse } from './pulse.js';

export type { Pulse, PulseConfig, PulseStats, RunOptions } from './pulse.js';