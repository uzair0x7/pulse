/**
 * End-to-end integration test for the composed PULSE pipeline.
 *
 * Unlike the per-module unit tests, this file submits realistic mixed load
 * to `createPulse().run()` and verifies that the parts compose correctly:
 * concurrency limits hold under pressure, priorities win over insertion
 * order, slot release happens on every termination path (success,
 * rejection, timeout, cancellation), and every submitted promise settles
 * exactly once.
 *
 * If a bug is ever introduced at a module boundary, this file should fail.
 * If it fails, do NOT relax the assertion — find the boundary bug.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PulseCancelledError,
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

// Yield to the microtask queue only — no timer, safe with fake timers.
function microtask(): Promise<void> {
  return Promise.resolve();
}

describe('integration / concurrency limit under sustained load', () => {
  it('never exceeds concurrency and completes all operations', async () => {
    const pulse = createPulse({ concurrency: 3, maxQueueSize: 100 });

    let currentActive = 0;
    let peakActive = 0;
    const completed: number[] = [];

    const operations = Array.from({ length: 50 }, (_, i) =>
      pulse.run(async () => {
        currentActive++;
        peakActive = Math.max(peakActive, currentActive);
        // Realistic async work: 5 microtask hops, no wall-clock dependency.
        for (let h = 0; h < 5; h++) await microtask();
        currentActive--;
        completed.push(i);
        return i;
      }),
    );

    const results = await Promise.all(operations);

    expect(results).toHaveLength(50);
    expect(results.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_, i) => i),
    );
    expect(completed).toHaveLength(50);
    expect(peakActive).toBeLessThanOrEqual(3);
    expect(pulse.activeCount).toBe(0);
    expect(pulse.pendingCount).toBe(0);
  });

  it('reaches concurrency limit (does not just run serially)', async () => {
    // This test guards against a class of bug where the scheduler "works"
    // but secretly serializes everything. If active never exceeds 1, the
    // scheduler is broken — this test must fail.
    const pulse = createPulse({ concurrency: 4, maxQueueSize: 100 });
    let peakActive = 0;
    let currentActive = 0;

    const operations = Array.from({ length: 20 }, () =>
      pulse.run(async () => {
        currentActive++;
        peakActive = Math.max(peakActive, currentActive);
        for (let h = 0; h < 3; h++) await microtask();
        currentActive--;
      }),
    );

    await Promise.all(operations);
    expect(peakActive).toBe(4); // exactly the limit, not more, not less
  });
});

describe('integration / priority precedence in mixed batch', () => {
  it('higher priority completes before lower priority overall', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 100 });
    const completionOrder: string[] = [];

    // Seed an active operation to force everything else into the queue.
    const gate = deferred<void>();
    const gatePromise = pulse.run(async () => { await gate.promise; });

    const submitted: Promise<unknown>[] = [];
    // Submit low first, then normal, then high, then critical — insertion
    // order is the reverse of desired execution order. If priority is
    // wired correctly, execution order must be critical → high → normal → low.
    for (let i = 0; i < 3; i++) {
      submitted.push(
        pulse.run(async () => { completionOrder.push(`low-${i}`); }, {
          priority: 'low',
        }),
      );
    }
    for (let i = 0; i < 3; i++) {
      submitted.push(
        pulse.run(async () => { completionOrder.push(`normal-${i}`); }, {
          priority: 'normal',
        }),
      );
    }
    for (let i = 0; i < 3; i++) {
      submitted.push(
        pulse.run(async () => { completionOrder.push(`high-${i}`); }, {
          priority: 'high',
        }),
      );
    }
    for (let i = 0; i < 3; i++) {
      submitted.push(
        pulse.run(async () => { completionOrder.push(`critical-${i}`); }, {
          priority: 'critical',
        }),
      );
    }

    gate.resolve();
    await gatePromise;
    await Promise.all(submitted);

    expect(completionOrder).toHaveLength(12);

    // Assert block ordering: all critical, then all high, then all normal, then all low.
    const firstHighIdx = completionOrder.findIndex((s) => s.startsWith('high'));
    const firstNormalIdx = completionOrder.findIndex((s) =>
      s.startsWith('normal'),
    );
    const firstLowIdx = completionOrder.findIndex((s) => s.startsWith('low'));
    const lastCriticalIdx =
      completionOrder.length -
      1 -
      [...completionOrder].reverse().findIndex((s) => s.startsWith('critical'));

    expect(lastCriticalIdx).toBeLessThan(firstHighIdx);
    expect(firstHighIdx).toBeLessThan(firstNormalIdx);
    expect(firstNormalIdx).toBeLessThan(firstLowIdx);
  });
});

describe('integration / mixed termination paths', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('releases every slot across success, rejection, timeout, cancellation', async () => {
    const pulse = createPulse({ concurrency: 2, maxQueueSize: 100 });

    const settledKinds: string[] = [];
    const promises: Promise<unknown>[] = [];

    // Mix: 5 successes, 3 user rejections, 3 timeouts, 3 cancellations.
    // Slot release must happen on every one of these 14 operations.

    for (let i = 0; i < 5; i++) {
      promises.push(
        pulse
          .run(async () => {
            await microtask();
            return `ok-${i}`;
          })
          .then(() => settledKinds.push('success')),
      );
    }

    for (let i = 0; i < 3; i++) {
      promises.push(
        pulse
          .run(async () => {
            await microtask();
            throw new Error(`user-err-${i}`);
          })
          .then(
            () => { throw new Error('should not resolve'); },
            () => settledKinds.push('rejection'),
          ),
      );
    }

    for (let i = 0; i < 3; i++) {
      const p = pulse.run(() => new Promise<void>(() => {}), { timeout: 100 });
      const a = p.catch((err) => {
        expect(err).toBeInstanceOf(PulseTimeoutError);
        settledKinds.push('timeout');
      });
      promises.push(a);
    }

    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      const p = pulse.run(
        async (ctx) => {
          await new Promise<void>((_, reject) => {
            ctx.signal.addEventListener('abort', () =>
              reject(ctx.signal.reason),
            );
          });
        },
        { signal: controller.signal },
      );
      controller.abort();
      const a = p.catch((err) => {
        expect(err).toBeInstanceOf(PulseCancelledError);
        settledKinds.push('cancellation');
      });
      promises.push(a);
    }

    // Advance fake timers so all timeouts fire.
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all(promises);

    expect(settledKinds.filter((k) => k === 'success')).toHaveLength(5);
    expect(settledKinds.filter((k) => k === 'rejection')).toHaveLength(3);
    expect(settledKinds.filter((k) => k === 'timeout')).toHaveLength(3);
    expect(settledKinds.filter((k) => k === 'cancellation')).toHaveLength(3);
    expect(settledKinds).toHaveLength(14);

    // After all settle: no leaked active or pending.
    expect(pulse.activeCount).toBe(0);
    expect(pulse.pendingCount).toBe(0);

    // Capacity is reusable.
    await expect(pulse.run(async () => 'recovered')).resolves.toBe('recovered');
  });
});

describe('integration / every promise settles exactly once', () => {
  it('50 mixed operations — all settle, count matches', async () => {
    const pulse = createPulse({ concurrency: 4, maxQueueSize: 100 });

    let resolveCount = 0;
    let rejectCount = 0;

    const operations: Promise<unknown>[] = [];
    for (let i = 0; i < 50; i++) {
      const kind = i % 4;
      let p: Promise<unknown>;
      if (kind === 0) {
        p = pulse.run(async () => 'ok');
      } else if (kind === 1) {
        p = pulse.run(async () => {
          throw new Error('reject');
        });
      } else if (kind === 2) {
        p = pulse.run(async (ctx) => {
          // Cancel itself via microtask, but only if not pre-cancelled.
          await microtask();
          if (!ctx.signal.aborted) {
            throw new PulseCancelledError();
          }
          throw new PulseCancelledError();
        });
      } else {
        p = pulse.run(async () => {
          await microtask();
          return 'ok';
        });
      }
      // Attach the handler IMMEDIATELY so there is no unhandled-rejection
      // window. This is the same discipline the executor's own tests use.
      const handled = p.then(
        () => { resolveCount++; },
        () => { rejectCount++; },
      );
      operations.push(handled);
    }

    await Promise.all(operations);

    // Exactly 50 settlements, split between resolve and reject.
    expect(resolveCount + rejectCount).toBe(50);
    expect(resolveCount).toBeGreaterThan(0);
    expect(rejectCount).toBeGreaterThan(0);
    expect(pulse.activeCount).toBe(0);
    expect(pulse.pendingCount).toBe(0);
  });
});

describe('integration / queue overflow and recovery', () => {
  it('rejects overflow, then accepts new work after drain', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 2 });

    const gate = deferred<void>();
    const hold = pulse.run(() => gate.promise);

    // Fill the queue: 2 allowed, third must overflow.
    const q1 = pulse.run(async () => 'q1');
    const q2 = pulse.run(async () => 'q2');
    const overflow = pulse.run(async () => 'overflow');

    await expect(overflow).rejects.toBeInstanceOf(PulseQueueFullError);

    gate.resolve();
    await hold;
    await expect(q1).resolves.toBe('q1');
    await expect(q2).resolves.toBe('q2');

    // Queue is now empty and capacity is available — new submissions work.
    await expect(pulse.run(async () => 'after')).resolves.toBe('after');
  });

  it('over many overflows, no state corruption', async () => {
    const pulse = createPulse({ concurrency: 1, maxQueueSize: 1 });
    const gate = deferred<void>();
    const hold = pulse.run(() => gate.promise);
    const slot = pulse.run(async () => 'slot');

    for (let i = 0; i < 10; i++) {
      await expect(pulse.run(async () => 'x')).rejects.toBeInstanceOf(
        PulseQueueFullError,
      );
    }

    gate.resolve();
    await hold;
    await expect(slot).resolves.toBe('slot');
    await expect(pulse.run(async () => 'final')).resolves.toBe('final');
  });
});

describe('integration / stats accuracy through a full cycle', () => {
  it('stats are accurate before, during, and after load', async () => {
    const pulse = createPulse({ concurrency: 3, maxQueueSize: 10 });

    expect(pulse.stats).toEqual({
      active: 0,
      pending: 0,
      maxConcurrency: 3,
      maxQueueSize: 10,
    });

    const d1 = deferred<void>();
    const d2 = deferred<void>();
    const d3 = deferred<void>();
    const d4 = deferred<void>();

    const p1 = pulse.run(() => d1.promise);
    const p2 = pulse.run(() => d2.promise);
    const p3 = pulse.run(() => d3.promise);
    const p4 = pulse.run(() => d4.promise);

    expect(pulse.stats).toEqual({
      active: 3,
      pending: 1,
      maxConcurrency: 3,
      maxQueueSize: 10,
    });

    d1.resolve();
    await p1;
    await tick();

    expect(pulse.stats).toEqual({
      active: 3,
      pending: 0,
      maxConcurrency: 3,
      maxQueueSize: 10,
    });

    d2.resolve(); d3.resolve(); d4.resolve();
    await Promise.all([p2, p3, p4]);

    expect(pulse.stats).toEqual({
      active: 0,
      pending: 0,
      maxConcurrency: 3,
      maxQueueSize: 10,
    });
  });
});