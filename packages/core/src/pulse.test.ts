import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PulseCancelledError,
  PulseConfigError,
  PulseQueueFullError,
  PulseTimeoutError,
} from './errors.js';
import { createPulse } from './pulse.js';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tick(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('createPulse / construction', () => {
  it('applies default config', () => {
    const pulse = createPulse();
    expect(pulse.stats.maxConcurrency).toBe(5);
    expect(pulse.stats.maxQueueSize).toBe(100);
  });

  it('accepts partial config — concurrency only', () => {
    const pulse = createPulse({ concurrency: 3 });
    expect(pulse.stats.maxConcurrency).toBe(3);
    expect(pulse.stats.maxQueueSize).toBe(100);
  });

  it('accepts partial config — maxQueueSize only', () => {
    const pulse = createPulse({ maxQueueSize: 25 });
    expect(pulse.stats.maxConcurrency).toBe(5);
    expect(pulse.stats.maxQueueSize).toBe(25);
  });

  it('accepts full config', () => {
    const pulse = createPulse({ concurrency: 10, maxQueueSize: 500 });
    expect(pulse.stats.maxConcurrency).toBe(10);
    expect(pulse.stats.maxQueueSize).toBe(500);
  });

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects invalid concurrency = %s',
    (value) => {
      expect(() => createPulse({ concurrency: value })).toThrow(PulseConfigError);
    },
  );

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects invalid maxQueueSize = %s',
    (value) => {
      expect(() => createPulse({ maxQueueSize: value })).toThrow(
        PulseConfigError,
      );
    },
  );

  it('PulseConfigError names the offending option', () => {
    try {
      createPulse({ concurrency: 0 });
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseConfigError);
      expect((err as PulseConfigError).option).toBe('concurrency');
    }
  });
});

describe('pulse.run / basic', () => {
  it('resolves with fn return value', async () => {
    const pulse = createPulse();
    await expect(pulse.run(async () => 42)).resolves.toBe(42);
  });

  it('propagates user errors unchanged', async () => {
    const pulse = createPulse();
    const err = new Error('user error');
    await expect(pulse.run(async () => { throw err; })).rejects.toBe(err);
  });

  it('propagates sync throw from fn', async () => {
    const pulse = createPulse();
    const err = new Error('sync boom');
    await expect(pulse.run(() => { throw err; })).rejects.toBe(err);
  });

  it('run is destructurable and does not depend on `this`', async () => {
    const pulse = createPulse();
    const { run } = pulse;
    await expect(run(async () => 'destructured')).resolves.toBe('destructured');
  });

  it('the pulse object is frozen', () => {
    const pulse = createPulse();
    expect(Object.isFrozen(pulse)).toBe(true);
    expect(() => {
      (pulse as unknown as { run: unknown }).run = () => Promise.resolve();
    }).toThrow(TypeError);
  });
});

describe('pulse.run / name and id', () => {
  it('uses the provided name as the operation id', async () => {
    const pulse = createPulse();
    let observedId: string | undefined;
    await pulse.run(
      async (ctx) => { observedId = ctx.id; },
      { name: 'fetch-products' },
    );
    expect(observedId).toBe('fetch-products');
  });

  it('generates a unique id when name is not provided', async () => {
    const pulse = createPulse();
    const ids: string[] = [];
    await pulse.run(async (ctx) => { ids.push(ctx.id); });
    await pulse.run(async (ctx) => { ids.push(ctx.id); });
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[0]).toMatch(/^pulse-\d+$/);
  });

  it('exposes attempt = 1 on the context', async () => {
    const pulse = createPulse();
    let observed: number | undefined;
    await pulse.run(async (ctx) => { observed = ctx.attempt; });
    expect(observed).toBe(1);
  });
});

describe('pulse.run / timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects with PulseTimeoutError', async () => {
    const pulse = createPulse();
    const p = pulse.run(() => new Promise<void>(() => {}), { timeout: 100 });
    const assertion = expect(p).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });

  it('aborts the context signal on timeout', async () => {
    const pulse = createPulse();
    let aborted = false;
    const p = pulse.run(
      async (ctx) => {
        ctx.signal.addEventListener('abort', () => { aborted = true; });
        await new Promise<void>(() => {});
      },
      { timeout: 100 },
    );
    const assertion = expect(p).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
    expect(aborted).toBe(true);
  });

  it('does not fire timeout if fn completes first', async () => {
    const pulse = createPulse();
    const result = await pulse.run(async () => 'fast', { timeout: 1000 });
    expect(result).toBe('fast');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('pulse.run / cancellation', () => {
  it('rejects pre-aborted signal without invoking fn', async () => {
    const pulse = createPulse();
    const controller = new AbortController();
    controller.abort(new Error('pre-aborted'));
    let fnCalled = false;
    await expect(
      pulse.run(
        async () => { fnCalled = true; },
        { signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(PulseCancelledError);
    expect(fnCalled).toBe(false);
  });

  it('cancels a running operation', async () => {
    const pulse = createPulse();
    const controller = new AbortController();
    const p = pulse.run(
      async (ctx) => {
        await new Promise<void>((_, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
        });
      },
      { signal: controller.signal },
    );
    controller.abort(new Error('cancel'));
    await expect(p).rejects.toBeInstanceOf(PulseCancelledError);
  });

  it('cancels a queued operation without invoking fn', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 5 });
    const d = deferred<void>();
    const controller = new AbortController();
    const p1 = pulse.run(() => d.promise);
    const p2 = pulse.run(
      async () => { throw new Error('should not run'); },
      { signal: controller.signal },
    );
    expect(pulse.pendingCount).toBe(1);
    controller.abort(new Error('cancel queued'));
    await expect(p2).rejects.toBeInstanceOf(PulseCancelledError);
    expect(pulse.pendingCount).toBe(0);
    d.resolve();
    await p1;
  });
});

describe('pulse.run / priority', () => {
  it('dispatches higher priority first when slot frees', async () => {
    const pulse = createPulse({ concurrency: 1 });
    const order: string[] = [];
    const d = deferred<void>();

    const p1 = pulse.run(async () => { await d.promise; });
    const pLow = pulse.run(
      async () => { order.push('low'); },
      { priority: 'low' },
    );
    const pNormal = pulse.run(
      async () => { order.push('normal'); },
      { priority: 'normal' },
    );
    const pCritical = pulse.run(
      async () => { order.push('critical'); },
      { priority: 'critical' },
    );

    d.resolve();
    await Promise.all([p1, pLow, pNormal, pCritical]);
    expect(order).toEqual(['critical', 'normal', 'low']);
  });
});

describe('pulse / concurrency and stats', () => {
  it('reports active and pending correctly', async () => {
    const pulse = createPulse({ concurrency: 2, maxQueueSize: 5 });
    const d1 = deferred<void>();
    const d2 = deferred<void>();
    const d3 = deferred<void>();

    const p1 = pulse.run(() => d1.promise);
    const p2 = pulse.run(() => d2.promise);
    const p3 = pulse.run(() => d3.promise);

    expect(pulse.activeCount).toBe(2);
    expect(pulse.pendingCount).toBe(1);
    expect(pulse.stats).toEqual({
      active: 2,
      pending: 1,
      maxConcurrency: 2,
      maxQueueSize: 5,
    });

    d1.resolve(); d2.resolve(); d3.resolve();
    await Promise.all([p1, p2, p3]);

    expect(pulse.activeCount).toBe(0);
    expect(pulse.pendingCount).toBe(0);
  });

  it('stats returns a fresh snapshot each access', () => {
    const pulse = createPulse();
    const snapshot = pulse.stats as { active: number };
    snapshot.active = 999;
    expect(pulse.stats.active).toBe(0);
  });
});

describe('pulse / queue overflow', () => {
  it('rejects with PulseQueueFullError', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 1 });
    const d = deferred<void>();
    const p1 = pulse.run(() => d.promise);
    const p2 = pulse.run(async () => 'queued-ok');
    await expect(pulse.run(async () => 'overflow')).rejects.toBeInstanceOf(
      PulseQueueFullError,
    );
    d.resolve();
    await p1;
    await p2;
  });

  it('accepts new submissions once capacity frees', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 1 });
    const d = deferred<void>();
    const p1 = pulse.run(() => d.promise);
    const p2 = pulse.run(async () => 'b');
    await expect(pulse.run(async () => 'c')).rejects.toBeInstanceOf(
      PulseQueueFullError,
    );
    d.resolve();
    await p1;
    await p2;
    await expect(pulse.run(async () => 'd')).resolves.toBe('d');
  });
});

describe('pulse / concurrency slot release', () => {
  it('releases slot after rejection', async () => {
    const pulse = createPulse({ concurrency: 1 });
    const err = new Error('fail');
    await expect(pulse.run(async () => { throw err; })).rejects.toBe(err);
    await expect(pulse.run(async () => 'next')).resolves.toBe('next');
  });

  it('releases slot after timeout', async () => {
    vi.useFakeTimers();
    try {
      const pulse = createPulse({ concurrency: 1 });
      const p1 = pulse.run(() => new Promise<void>(() => {}), { timeout: 100 });
      const a = expect(p1).rejects.toBeInstanceOf(PulseTimeoutError);
      await vi.advanceTimersByTimeAsync(100);
      await a;
      await expect(pulse.run(async () => 'next')).resolves.toBe('next');
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases slot after cancellation', async () => {
    const pulse = createPulse({ concurrency: 1 });
    const controller = new AbortController();
    const p1 = pulse.run(
      async (ctx) => {
        await new Promise<void>((_, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
        });
      },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(p1).rejects.toBeInstanceOf(PulseCancelledError);
    await tick();
    expect(pulse.activeCount).toBe(0);
    await expect(pulse.run(async () => 'next')).resolves.toBe('next');
  });
});