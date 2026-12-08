import { describe, expect, it } from 'vitest';
import * as Pulse from './index.js';

describe('@pulse-js/core public surface', () => {
  it('exports the error hierarchy', () => {
    expect(Pulse.PulseError).toBeDefined();
    expect(Pulse.PulseTimeoutError).toBeDefined();
    expect(Pulse.PulseCancelledError).toBeDefined();
    expect(Pulse.PulseQueueFullError).toBeDefined();
    expect(Pulse.PulseShutdownError).toBeDefined();
    expect(Pulse.PulseConfigError).toBeDefined();
  });

  it('exports lifecycle helpers', () => {
    expect(Pulse.canTransition).toBeTypeOf('function');
    expect(Pulse.assertTransition).toBeTypeOf('function');
    expect(Pulse.isTerminal).toBeTypeOf('function');
    expect(Pulse.legalTransitionsFrom).toBeTypeOf('function');
  });

  it('rejects illegal transitions through the public API', () => {
    expect(() => Pulse.assertTransition('created', 'completed')).toThrow(
      Pulse.PulseError,
    );
  });
});