import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('exports createPulse', () => {
    expect(Pulse.createPulse).toBeTypeOf('function');
  });

  it('does not export internal engine modules', () => {
    const surface = Pulse as unknown as Record<string, unknown>;
    // These are internal, deliberately not on the public surface.
    // Bracket access is required here: `noPropertyAccessFromIndexSignature`
    // forbids dot access on Record<string, unknown>, which is exactly the
    // typo-prevention behavior we want.
    expect(surface['Scheduler']).toBeUndefined();
    expect(surface['OperationQueue']).toBeUndefined();
    expect(surface['execute']).toBeUndefined();
    expect(surface['assertTransition']).toBeUndefined();
    expect(surface['canTransition']).toBeUndefined();
    expect(surface['isTerminal']).toBeUndefined();
    expect(surface['legalTransitionsFrom']).toBeUndefined();
  });

  it('produces a working pulse instance from createPulse', async () => {
    const pulse = Pulse.createPulse();
    await expect(pulse.run(async () => 42)).resolves.toBe(42);
  });

  it('propagates PulseTimeoutError through the public surface', async () => {
    vi.useFakeTimers();
    try {
      const pulse = Pulse.createPulse();
      const p = pulse.run(() => new Promise<void>(() => {}), { timeout: 50 });
      const a = expect(p).rejects.toBeInstanceOf(Pulse.PulseTimeoutError);
      await vi.advanceTimersByTimeAsync(50);
      await a;
    } finally {
      vi.useRealTimers();
    }
  });

  it('propagates PulseCancelledError through the public surface', async () => {
    const pulse = Pulse.createPulse();
    const controller = new AbortController();
    controller.abort();
    await expect(
      pulse.run(async () => undefined, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(Pulse.PulseCancelledError);
  });
});