import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PulseCancelledError,
  PulseConfigError,
  PulseQueueFullError,
  PulseTimeoutError,
} from './errors.js';
import { Scheduler } from './scheduler.js';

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

/**
 * Yields to the macrotask queue so that all pending microtasks (pump calls
 * scheduled from settle handlers, etc.) have a chance to run. Safe with
 * real timers only.
 */
function tick(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe('Scheduler / construction', () => {
  it('accepts valid concurrency and maxQueueSize', () => {
    expect(
      () => new Scheduler({ concurrency: 1, maxQueueSize: 10 }),
    ).not.toThrow();
    expect(
      () => new Scheduler({ concurrency: 100, maxQueueSize: 1000 }),
    ).not.toThrow();
  });

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects concurrency = %s',
    (value) => {
      expect(
        () => new Scheduler({ concurrency: value, maxQueueSize: 10 }),
      ).toThrow(PulseConfigError);
    },
  );

  it.each([0, -1, 1.5, NaN, Infinity])(
    'rejects maxQueueSize = %s',
    (value) => {
      expect(
        () => new Scheduler({ concurrency: 1, maxQueueSize: value }),
      ).toThrow(PulseConfigError);
    },
  );

  it('PulseConfigError names the offending option', () => {
    try {
      new Scheduler({ concurrency: 0, maxQueueSize: 10 });
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseConfigError);
      expect((err as PulseConfigError).option).toBe('concurrency');
    }
  });
});

describe('Scheduler / basic dispatch', () => {
  it('returns the resolved value', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    await expect(s.submit(async () => 42)).resolves.toBe(42);
  });

  it('propagates async rejection', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const err = new Error('boom');
    await expect(s.submit(async () => { throw err; })).rejects.toBe(err);
  });

  it('propagates sync throw from fn', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const err = new Error('sync boom');
    await expect(
      s.submit(() => { throw err; }),
    ).rejects.toBe(err);
  });

  it('uses the caller-provided id', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    let observedId: string | undefined;
    await s.submit(
      async (ctx) => { observedId = ctx.id; },
      { id: 'my-op' },
    );
    expect(observedId).toBe('my-op');
  });

  it('generates unique ids when not provided', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const seen: string[] = [];
    await s.submit(async (ctx) => { seen.push(ctx.id); });
    await s.submit(async (ctx) => { seen.push(ctx.id); });
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0]).toMatch(/^pulse-\d+$/);
  });

  it('passes attempt = 1 to fn', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    let observed: number | undefined;
    await s.submit(async (ctx) => { observed = ctx.attempt; });
    expect(observed).toBe(1);
  });
});

describe('Scheduler / concurrency', () => {
  it('runs up to concurrency in parallel and queues the rest', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const d1 = deferred<string>();
    const d2 = deferred<string>();
    const d3 = deferred<string>();

    const p1 = s.submit(() => d1.promise);
    const p2 = s.submit(() => d2.promise);
    const p3 = s.submit(() => d3.promise);

    expect(s.activeCount).toBe(2);
    expect(s.pendingCount).toBe(1);

    d1.resolve('a');
    await p1;
    await tick();
    expect(s.activeCount).toBe(2);
    expect(s.pendingCount).toBe(0);

    d2.resolve('b');
    d3.resolve('c');
    expect(await p2).toBe('b');
    expect(await p3).toBe('c');
  });

  it('respects concurrency = 1 (strict serial)', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
    const order: string[] = [];
    const d = deferred<void>();

    const p1 = s.submit(async () => {
      order.push('a-start');
      await d.promise;
      order.push('a-end');
    });
    const p2 = s.submit(async () => {
      order.push('b');
    });

    expect(order).toEqual(['a-start']);
    expect(s.pendingCount).toBe(1);

    d.resolve();
    await p1;
    await p2;
    expect(order).toEqual(['a-start', 'a-end', 'b']);
  });

  it('releases slot on rejection', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
    const err = new Error('first fails');
    const p1 = s.submit(async () => { throw err; });
    const p2 = s.submit(async () => 'second');

    await expect(p1).rejects.toBe(err);
    await expect(p2).resolves.toBe('second');
  });

  it('releases slot on timeout', async () => {
    vi.useFakeTimers();
    try {
      const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
      const p1 = s.submit(
        () => new Promise<string>(() => {}),
        { timeout: 500 },
      );
      const p2 = s.submit(async () => 'second');

      const a1 = expect(p1).rejects.toBeInstanceOf(PulseTimeoutError);
      await vi.advanceTimersByTimeAsync(500);
      await a1;

      expect(await p2).toBe('second');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Scheduler / priority dispatch', () => {
  it('dispatches higher-priority work first when slot frees', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
    const order: string[] = [];
    const d1 = deferred<void>();
    const dN = deferred<void>();
    const dC = deferred<void>();
    const dL = deferred<void>();

    const p1 = s.submit(async () => {
      order.push('first');
      await d1.promise;
    });
    const pN = s.submit(async () => { order.push('normal'); await dN.promise; }, {
      priority: 'normal',
    });
    const pC = s.submit(async () => { order.push('critical'); await dC.promise; }, {
      priority: 'critical',
    });
    const pL = s.submit(async () => { order.push('low'); await dL.promise; }, {
      priority: 'low',
    });

    d1.resolve();
    await p1;
    await tick();
    // Critical must run before normal and low.
    expect(order).toEqual(['first', 'critical']);

    dC.resolve();
    await pC;
    await tick();
    expect(order).toEqual(['first', 'critical', 'normal']);

    dN.resolve();
    await pN;
    await tick();
    expect(order).toEqual(['first', 'critical', 'normal', 'low']);

    dL.resolve();
    await pL;
  });

  it('preserves FIFO within the same priority', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
    const order: number[] = [];
    const d = deferred<void>();
    const p1 = s.submit(async () => { await d.promise; });
    const p2 = s.submit(async () => { order.push(1); }, { priority: 'high' });
    const p3 = s.submit(async () => { order.push(2); }, { priority: 'high' });
    const p4 = s.submit(async () => { order.push(3); }, { priority: 'high' });

    d.resolve();
    await Promise.all([p1, p2, p3, p4]);
    expect(order).toEqual([1, 2, 3]);
  });
});

describe('Scheduler / cancellation', () => {
  it('rejects pre-aborted signal without enqueuing or invoking fn', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const controller = new AbortController();
    controller.abort(new Error('already aborted'));
    let fnCalled = false;
    await expect(
      s.submit(
        async () => { fnCalled = true; },
        { signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(PulseCancelledError);
    expect(fnCalled).toBe(false);
    expect(s.pendingCount).toBe(0);
    expect(s.activeCount).toBe(0);
  });

  it('cancels while queued without invoking fn, and frees queue capacity', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 2 });
    const d = deferred<void>();
    const controller = new AbortController();

    const p1 = s.submit(() => d.promise);
    const p2 = s.submit(
      async () => { throw new Error('should not run'); },
      { signal: controller.signal },
    );

    expect(s.pendingCount).toBe(1);

    controller.abort(new Error('cancel queued'));
    await expect(p2).rejects.toBeInstanceOf(PulseCancelledError);
    expect(s.pendingCount).toBe(0);

    // Free capacity must be reused.
    const p3 = s.submit(async () => 'ok');
    d.resolve();
    await p1;
    await expect(p3).resolves.toBe('ok');
  });

  it('cancels a running operation via the executor', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 10 });
    const controller = new AbortController();
    const p = s.submit(
      async (ctx) => {
        await new Promise<void>((resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
        });
      },
      { signal: controller.signal },
    );

    controller.abort(new Error('cancel running'));
    await expect(p).rejects.toBeInstanceOf(PulseCancelledError);
    await tick();
    expect(s.activeCount).toBe(0);
  });

  it('does not double-reject when cancellation races completion', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 10 });
    const controller = new AbortController();
    const d = deferred<string>();
    const p = s.submit(() => d.promise, { signal: controller.signal });

    // Complete first, then abort — abort must be a no-op.
    d.resolve('done');
    await expect(p).resolves.toBe('done');
    controller.abort();
    await tick();
    expect(s.activeCount).toBe(0);
  });
});

describe('Scheduler / queue capacity', () => {
  it('rejects with PulseQueueFullError when queue is full', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 1 });
    const d = deferred<void>();
    const p1 = s.submit(() => d.promise);
    const p2 = s.submit(async () => 'queued-ok');
    // Queue (capacity 1) now holds p2. The next submit must be rejected.
    await expect(s.submit(async () => 'overflow')).rejects.toBeInstanceOf(
      PulseQueueFullError,
    );
    d.resolve();
    await p1;
    await p2;
  });

  it('accepts new submissions once slots free', async () => {
    const s = new Scheduler({ concurrency: 1, maxQueueSize: 1 });
    const d = deferred<void>();
    const p1 = s.submit(() => d.promise);
    const p2 = s.submit(async () => 'b');
    await expect(s.submit(async () => 'c')).rejects.toBeInstanceOf(
      PulseQueueFullError,
    );
    d.resolve();
    await p1;
    await p2;
    await expect(s.submit(async () => 'd')).resolves.toBe('d');
  });
});

describe('Scheduler / stats', () => {
  it('reports active and pending accurately', async () => {
    const s = new Scheduler({ concurrency: 2, maxQueueSize: 5 });
    const d1 = deferred<void>();
    const d2 = deferred<void>();
    const d3 = deferred<void>();
    const d4 = deferred<void>();
    const d5 = deferred<void>();

    const p1 = s.submit(() => d1.promise);
    const p2 = s.submit(() => d2.promise);
    const p3 = s.submit(() => d3.promise);
    const p4 = s.submit(() => d4.promise);
    const p5 = s.submit(() => d5.promise);

    expect(s.stats).toEqual({
      active: 2,
      pending: 3,
      maxConcurrency: 2,
      maxQueueSize: 5,
    });

    d1.resolve();
    d2.resolve();
    d3.resolve();
    d4.resolve();
    d5.resolve();
    await Promise.all([p1, p2, p3, p4, p5]);

    expect(s.stats).toEqual({
      active: 0,
      pending: 0,
      maxConcurrency: 2,
      maxQueueSize: 5,
    });
  });
});