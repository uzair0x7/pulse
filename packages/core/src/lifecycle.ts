/**
 * Operation lifecycle: the eight states and the legal transitions between
 * them. This module is the single source of truth for state validity; the
 * executor must route every state change through `assertTransition` before
 * applying it. Illegal transitions are a bug in PULSE, not in user code.
 *
 * The `retrying` state exists from day one even though retry policies ship
 * in Phase 2. Reserving the state now means adding retries later does not
 * change the state enum, the event names, or the public `OperationState`
 * type — a non-breaking addition.
 */

import { PulseError } from './errors.js';

export type OperationState =
  | 'created'
  | 'queued'
  | 'running'
  | 'retrying'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timed_out';

const TERMINAL_STATES: ReadonlySet<OperationState> = new Set<OperationState>([
  'completed',
  'failed',
  'cancelled',
  'timed_out',
]);

const TRANSITIONS: Readonly<Record<OperationState, readonly OperationState[]>> = {
  created: ['queued', 'cancelled'],
  queued: ['running', 'cancelled'],
  running: ['completed', 'failed', 'cancelled', 'timed_out', 'retrying'],
  retrying: ['queued', 'cancelled'],
  completed: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export function isTerminal(state: OperationState): boolean {
  return TERMINAL_STATES.has(state);
}

export function canTransition(
  from: OperationState,
  to: OperationState,
): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(
  from: OperationState,
  to: OperationState,
): void {
  if (!canTransition(from, to)) {
    throw new PulseError(
      'PULSE_INVALID_TRANSITION',
      `Invalid lifecycle transition: ${from} → ${to}`,
    );
  }
}

export function legalTransitionsFrom(
  state: OperationState,
): readonly OperationState[] {
  return TRANSITIONS[state];
}