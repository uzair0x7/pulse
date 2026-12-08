import { describe, expect, it } from 'vitest';
import { PulseConfigError, PulseQueueFullError } from './errors.js';
import { OperationQueue, type Priority } from './queue.js';

const PRIORITIES: readonly Priority[] = ['critical', 'high', 'normal', 'low'];

describe('OperationQueue / construction', () => {
  it('accepts a positive integer maxSize', () => {
    expect(() => new OperationQueue<string>(1)).not.toThrow();
    expect(() => new OperationQueue<string>(100)).not.toThrow();
  });

  it('rejects maxSize of 0', () => {
    expect(() => new OperationQueue<string>(0)).toThrow(PulseConfigError);
  });

  it('rejects negative maxSize', () => {
    expect(() => new OperationQueue<string>(-1)).toThrow(PulseConfigError);
  });

  it('rejects non-integer maxSize', () => {
    expect(() => new OperationQueue<string>(1.5)).toThrow(PulseConfigError);
  });

  it('rejects NaN maxSize', () => {
    expect(() => new OperationQueue<string>(NaN)).toThrow(PulseConfigError);
  });

  it('rejects Infinity maxSize', () => {
    expect(() => new OperationQueue<string>(Infinity)).toThrow(PulseConfigError);
  });
});

describe('OperationQueue / basic FIFO', () => {
  it('returns items in insertion order when priority is the same', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a', 'normal');
    q.enqueue('b', 'normal');
    q.enqueue('c', 'normal');
    expect(q.dequeue()).toBe('a');
    expect(q.dequeue()).toBe('b');
    expect(q.dequeue()).toBe('c');
  });

  it('returns undefined on empty dequeue', () => {
    const q = new OperationQueue<string>(10);
    expect(q.dequeue()).toBeUndefined();
  });

  it('defaults to normal priority', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a');
    expect(q.counts().normal).toBe(1);
  });

  it('preserves FIFO order within each priority level independently', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('c1', 'critical');
    q.enqueue('n1', 'normal');
    q.enqueue('c2', 'critical');
    q.enqueue('n2', 'normal');
    expect(q.dequeue()).toBe('c1');
    expect(q.dequeue()).toBe('c2');
    expect(q.dequeue()).toBe('n1');
    expect(q.dequeue()).toBe('n2');
  });
});

describe('OperationQueue / priority ordering', () => {
  it('dequeues critical before high before normal before low', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('low1', 'low');
    q.enqueue('normal1', 'normal');
    q.enqueue('high1', 'high');
    q.enqueue('critical1', 'critical');
    expect(q.dequeue()).toBe('critical1');
    expect(q.dequeue()).toBe('high1');
    expect(q.dequeue()).toBe('normal1');
    expect(q.dequeue()).toBe('low1');
  });

  it('dequeues strictly by priority regardless of insertion order', () => {
    const q = new OperationQueue<string>(10);
    // Insert in reverse priority order, then out-of-band interleaved.
    q.enqueue('low', 'low');
    q.enqueue('normal', 'normal');
    q.enqueue('high', 'high');
    q.enqueue('critical', 'critical');
    q.enqueue('high2', 'high');
    expect(q.dequeue()).toBe('critical');
    expect(q.dequeue()).toBe('high');
    expect(q.dequeue()).toBe('high2');
    expect(q.dequeue()).toBe('normal');
    expect(q.dequeue()).toBe('low');
  });

  it('peek respects priority order', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('low', 'low');
    q.enqueue('critical', 'critical');
    expect(q.peek()).toBe('critical');
  });
});

describe('OperationQueue / capacity', () => {
  it('isFull and isEmpty reflect state correctly', () => {
    const q = new OperationQueue<string>(2);
    expect(q.isEmpty).toBe(true);
    expect(q.isFull).toBe(false);
    q.enqueue('a');
    expect(q.isEmpty).toBe(false);
    expect(q.isFull).toBe(false);
    q.enqueue('b');
    expect(q.isFull).toBe(true);
    expect(q.capacity).toBe(2);
    expect(q.size).toBe(2);
  });

  it('throws PulseQueueFullError on overflow', () => {
    const q = new OperationQueue<string>(2);
    q.enqueue('a');
    q.enqueue('b');
    expect(() => q.enqueue('c')).toThrow(PulseQueueFullError);
  });

  it('PulseQueueFullError carries maxQueueSize and currentSize', () => {
    const q = new OperationQueue<string>(1);
    q.enqueue('a');
    try {
      q.enqueue('b');
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseQueueFullError);
      expect((err as PulseQueueFullError).maxQueueSize).toBe(1);
      expect((err as PulseQueueFullError).currentSize).toBe(1);
    }
  });

  it('accepts new enqueues after dequeue frees space', () => {
    const q = new OperationQueue<string>(2);
    q.enqueue('a');
    q.enqueue('b');
    expect(q.isFull).toBe(true);
    q.dequeue();
    expect(q.isFull).toBe(false);
    expect(() => q.enqueue('c')).not.toThrow();
    expect(q.size).toBe(2);
  });
});

describe('OperationQueue / priority validation', () => {
  it('rejects an invalid priority value at runtime', () => {
    const q = new OperationQueue<string>(10);
    // Cast through unknown to bypass TypeScript's compile-time check — this
    // models a JavaScript caller passing a bad string.
    expect(() => q.enqueue('a', 'urgent' as unknown as Priority)).toThrow(
      PulseConfigError,
    );
  });

  it('PulseConfigError names the offending option', () => {
    const q = new OperationQueue<string>(10);
    try {
      q.enqueue('a', 'urgent' as unknown as Priority);
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(PulseConfigError);
      expect((err as PulseConfigError).option).toBe('priority');
    }
  });
});

describe('OperationQueue / remove', () => {
  it('removes matching items and returns them', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a', 'normal');
    q.enqueue('b', 'normal');
    q.enqueue('c', 'normal');
    const removed = q.remove((item) => item === 'b');
    expect(removed).toEqual(['b']);
    expect(q.size).toBe(2);
    expect(q.dequeue()).toBe('a');
    expect(q.dequeue()).toBe('c');
  });

  it('preserves order of remaining items', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a', 'normal');
    q.enqueue('b', 'normal');
    q.enqueue('c', 'normal');
    q.enqueue('d', 'normal');
    q.remove((item) => item === 'b' || item === 'd');
    expect(q.dequeue()).toBe('a');
    expect(q.dequeue()).toBe('c');
  });

  it('removed items come back in priority order', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('low', 'low');
    q.enqueue('critical', 'critical');
    q.enqueue('high', 'high');
    const removed = q.remove((item) => item !== undefined);
    expect(removed).toEqual(['critical', 'high', 'low']);
    expect(q.isEmpty).toBe(true);
  });

  it('returns empty array when no items match', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a');
    expect(q.remove(() => false)).toEqual([]);
    expect(q.size).toBe(1);
  });

  it('predicate receives every item regardless of priority', () => {
    const q = new OperationQueue<string>(10);
    for (const p of PRIORITIES) {
      q.enqueue(`item-${p}`, p);
    }
    const seen: string[] = [];
    q.remove((item) => {
      seen.push(item);
      return false;
    });
    expect(seen.sort()).toEqual(
      ['item-critical', 'item-high', 'item-low', 'item-normal'].sort(),
    );
  });
});

describe('OperationQueue / drain', () => {
  it('returns all items in priority order and empties the queue', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('low', 'low');
    q.enqueue('normal', 'normal');
    q.enqueue('high', 'high');
    q.enqueue('critical', 'critical');
    const drained = q.drain();
    expect(drained).toEqual(['critical', 'high', 'normal', 'low']);
    expect(q.size).toBe(0);
    expect(q.isEmpty).toBe(true);
  });

  it('returns an empty array when the queue is already empty', () => {
    const q = new OperationQueue<string>(10);
    expect(q.drain()).toEqual([]);
  });

  it('allows new enqueues after drain', () => {
    const q = new OperationQueue<string>(2);
    q.enqueue('a');
    q.enqueue('b');
    q.drain();
    expect(() => q.enqueue('c')).not.toThrow();
    expect(q.dequeue()).toBe('c');
  });
});

describe('OperationQueue / counts', () => {
  it('reports counts per priority reflecting current state', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('c1', 'critical');
    q.enqueue('c2', 'critical');
    q.enqueue('h1', 'high');
    q.enqueue('n1', 'normal');
    q.enqueue('l1', 'low');
    expect(q.counts()).toEqual({
      critical: 2,
      high: 1,
      normal: 1,
      low: 1,
    });
    q.dequeue();
    expect(q.counts()).toEqual({
      critical: 1,
      high: 1,
      normal: 1,
      low: 1,
    });
  });

  it('returns zeros on an empty queue', () => {
    const q = new OperationQueue<string>(10);
    expect(q.counts()).toEqual({
      critical: 0,
      high: 0,
      normal: 0,
      low: 0,
    });
  });

  it('mutating the returned counts object does not affect the queue', () => {
    const q = new OperationQueue<string>(10);
    q.enqueue('a');
    const snapshot = q.counts() as { normal: number };
    snapshot.normal = 999;
    expect(q.counts().normal).toBe(1);
  });
});