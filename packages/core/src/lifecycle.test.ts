import { describe, expect, it } from 'vitest';
import { PulseError } from './errors.js';
import {
  assertTransition,
  canTransition,
  isTerminal,
  legalTransitionsFrom,
  type OperationState,
} from './lifecycle.js';

const ALL_STATES: readonly OperationState[] = [
  'created',
  'queued',
  'running',
  'retrying',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
];

const TERMINAL_STATES: readonly OperationState[] = [
  'completed',
  'failed',
  'cancelled',
  'timed_out',
];

const NON_TERMINAL_STATES = ALL_STATES.filter(
  (s) => !TERMINAL_STATES.includes(s),
);

const LEGAL_TRANSITIONS: readonly (readonly [OperationState, OperationState])[] = [
  ['created', 'queued'],
  ['created', 'cancelled'],
  ['queued', 'running'],
  ['queued', 'cancelled'],
  ['running', 'completed'],
  ['running', 'failed'],
  ['running', 'cancelled'],
  ['running', 'timed_out'],
  ['running', 'retrying'],
  ['retrying', 'queued'],
  ['retrying', 'cancelled'],
];

describe('lifecycle / isTerminal', () => {
  it.each(TERMINAL_STATES)('%s is terminal', (state) => {
    expect(isTerminal(state)).toBe(true);
  });

  it.each(NON_TERMINAL_STATES)('%s is not terminal', (state) => {
    expect(isTerminal(state)).toBe(false);
  });
});

describe('lifecycle / transitions', () => {
  // NOTE: Vitest's `it.each` SPREADS array elements as separate callback
  // arguments. A pair `['created', 'queued']` becomes `callback('created',
  // 'queued')`. Do NOT destructure the first argument here — doing so
  // destructures the string itself, which is the bug that was caught by
  // `noUncheckedIndexedAccess` in the first place.
  it.each(LEGAL_TRANSITIONS)('%s → %s is legal', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  it('canTransition returns false for every pair not in the legal set', () => {
    const legalKeys = new Set(LEGAL_TRANSITIONS.map(([f, t]) => `${f}->${t}`));
    for (const from of ALL_STATES) {
      for (const to of ALL_STATES) {
        if (!legalKeys.has(`${from}->${to}`)) {
          expect(canTransition(from, to)).toBe(false);
        }
      }
    }
  });

  it('assertTransition throws PulseError with PULSE_INVALID_TRANSITION', () => {
    try {
      assertTransition('created', 'completed');
      expect.fail('expected assertTransition to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseError);
      expect((err as PulseError).code).toBe('PULSE_INVALID_TRANSITION');
    }
  });

  it.each(TERMINAL_STATES)(
    'terminal state %s has no outgoing transitions',
    (state) => {
      expect(legalTransitionsFrom(state)).toEqual([]);
      for (const to of ALL_STATES) {
        expect(canTransition(state, to)).toBe(false);
      }
    },
  );

  it('running → queued is illegal (must route through retrying)', () => {
    expect(canTransition('running', 'queued')).toBe(false);
  });

  it('every state listed in ALL_STATES is reachable from created', () => {
    // BFS from 'created' over legal transitions — verifies the state graph
    // has no orphans. If a state is added to the enum but not reachable,
    // this test fails and prevents a silent dead state.
    const seen = new Set<OperationState>(['created']);
    const queue: OperationState[] = ['created'];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const next of legalTransitionsFrom(current)) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    expect([...seen].sort()).toEqual([...ALL_STATES].sort());
  });
});