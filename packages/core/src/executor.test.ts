import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PulseCancelledError, PulseTimeoutError } from './errors.js';
import { execute, type OperationContext } from './executor.js';

describe('executor / basic execution', () => {
  it('returns the resolved value', async () => {
    const result = await execute(async () => 42, { id: 'op1' });
    expect(result).toBe(42);
  });

  it('provides signal, id, and default attempt to fn', async () => {
    let ctx: OperationContext | undefined;
    await execute(
      async (c) => {
        ctx = c;
        return undefined;
      },
      { id: 'op2' },
    );
    expect(ctx).toBeDefined();
    expect(ctx!.signal).toBeInstanceOf(AbortSignal);
    expect(ctx!.signal.aborted).toBe(false);
    expect(ctx!.id).toBe('op2');
    expect(ctx!.attempt).toBe(1);
  });

  it('passes the requested attempt number', async () => {
    let attempt: number | undefined;
    await execute(
      async (c) => {
        attempt = c.attempt;
        return undefined;
      },
      { id: 'op3', attempt: 5 },
    );
    expect(attempt).toBe(5);
  });

  it('propagates synchronous throws as rejections', async () => {
    const err = new Error('sync boom');
    await expect(
      execute(() => {
        throw err;
      }, { id: 'op4' }),
    ).rejects.toBe(err);
  });

  it('propagates asynchronous rejections', async () => {
    const err = new Error('async boom');
    await expect(
      execute(
        async () => {
          throw err;
        },
        { id: 'op5' },
      ),
    ).rejects.toBe(err);
  });
});

describe('executor / timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // IMPORTANT — the pattern used in every timeout test below:
  //   const assertion = expect(promise).rejects...
  //   await vi.advanceTimersByTimeAsync(ms);
  //   await assertion;
  // The rejection handler MUST be attached BEFORE the timers advance.
  // advanceTimersByTimeAsync fires the timer synchronously, which calls
  // reject() on the promise. If no listener is attached at that moment,
  // Node fires `unhandledRejection` and the test suite fails with
  // "Errors: N errors" even though the assertions pass.

  it('rejects with PulseTimeoutError when fn exceeds timeout', async () => {
    const promise = execute(() => new Promise(() => {}), {
      id: 'op6',
      timeout: 1000,
    });
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
  });

  it('aborts the operation signal on timeout', async () => {
    let signalAborted = false;
    const promise = execute(
      async (ctx) => {
        ctx.signal.addEventListener('abort', () => {
          signalAborted = true;
        });
        await new Promise(() => {});
      },
      { id: 'op7', timeout: 1000 },
    );
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(signalAborted).toBe(true);
  });

  it('does not fire timeout if fn completes first', async () => {
    const result = await execute(async () => 'fast', {
      id: 'op8',
      timeout: 1000,
    });
    expect(result).toBe('fast');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
  });

  it('clears timer after successful completion', async () => {
    await execute(async () => 'ok', { id: 'op9', timeout: 5000 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears timer after timeout fires', async () => {
    const promise = execute(() => new Promise(() => {}), {
      id: 'op10',
      timeout: 1000,
    });
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores late fn resolution after timeout', async () => {
    let resolveFn: ((value: string) => void) | undefined;
    const fnPromise = new Promise<string>((resolve) => {
      resolveFn = resolve;
    });
    const promise = execute(() => fnPromise, { id: 'op11', timeout: 1000 });
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;

    resolveFn!('late');
    await Promise.resolve();

    await expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
  });

  it('ignores late fn rejection after timeout', async () => {
    let rejectFn: ((err: Error) => void) | undefined;
    const fnPromise = new Promise<string>((_, reject) => {
      rejectFn = reject;
    });
    const promise = execute(() => fnPromise, { id: 'op12', timeout: 1000 });
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;

    rejectFn!(new Error('late'));
    await Promise.resolve();

    await expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
  });
});

describe('executor / external cancellation', () => {
  it('does not invoke fn if signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('pre-aborted'));
    let fnCalled = false;
    await expect(
      execute(
        async () => {
          fnCalled = true;
          return undefined;
        },
        { id: 'op13', signal: controller.signal },
      ),
    ).rejects.toBeInstanceOf(PulseCancelledError);
    expect(fnCalled).toBe(false);
  });

  it('preserves the abort reason as the error cause', async () => {
    const controller = new AbortController();
    const reason = new Error('the reason');
    controller.abort(reason);
    try {
      await execute(async () => undefined, {
        id: 'op14',
        signal: controller.signal,
      });
      expect.fail('expected rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseCancelledError);
      expect((err as PulseCancelledError).cause).toBe(reason);
    }
  });

  it('cancels during execution and aborts the operation signal', async () => {
    const controller = new AbortController();
    let signalAborted = false;
    const promise = execute(
      async (ctx) => {
        ctx.signal.addEventListener('abort', () => {
          signalAborted = true;
        });
        await new Promise(() => {});
      },
      { id: 'op15', signal: controller.signal },
    );
    controller.abort(new Error('user cancel'));
    await expect(promise).rejects.toBeInstanceOf(PulseCancelledError);
    expect(signalAborted).toBe(true);
  });

  it('ignores late resolution after cancellation', async () => {
    const controller = new AbortController();
    let resolveFn: ((value: string) => void) | undefined;
    const fnPromise = new Promise<string>((resolve) => {
      resolveFn = resolve;
    });
    const promise = execute(() => fnPromise, {
      id: 'op16',
      signal: controller.signal,
    });
    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(PulseCancelledError);
    resolveFn!('late');
    await Promise.resolve();
    await expect(promise).rejects.toBeInstanceOf(PulseCancelledError);
  });

  it('does not react to abort after successful completion', async () => {
    const controller = new AbortController();
    const result = await execute(async () => 'done', {
      id: 'op17',
      signal: controller.signal,
    });
    expect(result).toBe('done');
    controller.abort();
    await Promise.resolve();
  });
});

describe('executor / combined timeout and cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cancellation wins if it fires before timeout', async () => {
    const controller = new AbortController();
    const promise = execute(() => new Promise(() => {}), {
      id: 'op18',
      timeout: 1000,
      signal: controller.signal,
    });
    controller.abort(new Error('cancel first'));
    await expect(promise).rejects.toBeInstanceOf(PulseCancelledError);
    await vi.advanceTimersByTimeAsync(2000);
    expect(vi.getTimerCount()).toBe(0);
    await expect(promise).rejects.toBeInstanceOf(PulseCancelledError);
  });

  it('timeout wins if it fires before cancellation', async () => {
    const controller = new AbortController();
    const promise = execute(() => new Promise(() => {}), {
      id: 'op19',
      timeout: 1000,
      signal: controller.signal,
    });
    const assertion = expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;

    controller.abort(new Error('too late'));
    await expect(promise).rejects.toBeInstanceOf(PulseTimeoutError);
  });
});