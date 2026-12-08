import { describe, expect, it } from 'vitest';
import {
  PulseCancelledError,
  PulseConfigError,
  PulseError,
  PulseQueueFullError,
  PulseShutdownError,
  PulseTimeoutError,
} from './errors.js';

describe('PulseError hierarchy', () => {
  it('base PulseError carries a code and is an Error', () => {
    const e = new PulseError('PULSE_TEST', 'test message');
    expect(e).toBeInstanceOf(Error);
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_TEST');
    expect(e.message).toBe('test message');
    expect(e.name).toBe('PulseError');
  });

  it('PulseTimeoutError includes timeoutMs and a stable code', () => {
    const e = new PulseTimeoutError(5000);
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_TIMEOUT');
    expect(e.timeoutMs).toBe(5000);
    expect(e.message).toContain('5000ms');
    expect(e.name).toBe('PulseTimeoutError');
  });

  it('PulseCancelledError without a reason has no cause', () => {
    const e = new PulseCancelledError();
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_CANCELLED');
    expect('cause' in e).toBe(false);
  });

  it('PulseCancelledError preserves the abort reason as cause', () => {
    const reason = new Error('user navigated away');
    const e = new PulseCancelledError(reason);
    expect(e.cause).toBe(reason);
  });

  it('PulseQueueFullError includes sizes and a stable code', () => {
    const e = new PulseQueueFullError(100, 100);
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_QUEUE_FULL');
    expect(e.maxQueueSize).toBe(100);
    expect(e.currentSize).toBe(100);
    expect(e.message).toContain('100/100');
  });

  it('PulseShutdownError has a stable code', () => {
    const e = new PulseShutdownError();
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_SHUTDOWN');
  });

  it('PulseConfigError identifies the offending option', () => {
    const e = new PulseConfigError('concurrency', 'must be a positive integer');
    expect(e).toBeInstanceOf(PulseError);
    expect(e.code).toBe('PULSE_CONFIG');
    expect(e.option).toBe('concurrency');
    expect(e.message).toContain('concurrency');
    expect(e.message).toContain('must be a positive integer');
  });
});