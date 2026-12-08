/**
 * Operation queue: a bounded, priority-ordered FIFO container.
 *
 * Contract:
 *   - Capacity is enforced. Enqueue past `maxSize` throws PulseQueueFullError.
 *     There is no "soft limit", no deferral, no eviction. Callers who want
 *     queue-overflow behavior other than rejection build it on top.
 *   - Dequeue returns the highest-priority item available. Priority order is
 *     strict: critical > high > normal > low.
 *   - Within the same priority, order is FIFO. Across priorities, the queue
 *     does not attempt to be fair — a sustained stream of critical items
 *     delays low items indefinitely. Fair scheduling is a scheduler-level
 *     concern (Phase 3), layered above this queue, not baked into it.
 *   - The queue is synchronous and allocation-cheap. No timers, no listeners,
 *     no async. Every method returns immediately.
 */

import { PulseConfigError, PulseQueueFullError } from './errors.js';

export type Priority = 'critical' | 'high' | 'normal' | 'low';

/**
 * Ordered highest-priority first. Used by dequeue/peek/count iteration.
 * Do not reorder without updating the exhaustive tests.
 */
const PRIORITY_ORDER: readonly Priority[] = [
  'critical',
  'high',
  'normal',
  'low',
];

function isValidPriority(value: unknown): value is Priority {
  return (
    value === 'critical' ||
    value === 'high' ||
    value === 'normal' ||
    value === 'low'
  );
}

export interface PriorityCounts {
  readonly critical: number;
  readonly high: number;
  readonly normal: number;
  readonly low: number;
}

export class OperationQueue<T> {
  private readonly byPriority: Record<Priority, T[]> = {
    critical: [],
    high: [],
    normal: [],
    low: [],
  };
  private totalCount = 0;
  private readonly maxSize: number;

  constructor(maxSize: number) {
    if (!Number.isInteger(maxSize) || maxSize <= 0) {
      throw new PulseConfigError(
        'maxQueueSize',
        `must be a positive integer, received ${maxSize}`,
      );
    }
    this.maxSize = maxSize;
  }

  /**
   * Adds an item at the given priority. Defaults to 'normal'.
   *
   * Throws PulseQueueFullError if the queue is at capacity. Throws
   * PulseConfigError if priority is not one of the four valid values — this
   * catches JavaScript callers passing e.g. an arbitrary string or undefined.
   */
  enqueue(payload: T, priority: Priority = 'normal'): void {
    if (!isValidPriority(priority)) {
      throw new PulseConfigError(
        'priority',
        `must be one of ${PRIORITY_ORDER.join(', ')}, received ${String(priority)}`,
      );
    }
    if (this.totalCount >= this.maxSize) {
      throw new PulseQueueFullError(this.maxSize, this.totalCount);
    }
    this.byPriority[priority].push(payload);
    this.totalCount++;
  }

  /**
   * Removes and returns the highest-priority item, or undefined if empty.
   * FIFO within priority.
   */
  dequeue(): T | undefined {
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.byPriority[priority];
      if (bucket.length > 0) {
        const item = bucket.shift()!;
        this.totalCount--;
        return item;
      }
    }
    return undefined;
  }

  /**
   * Returns the item that `dequeue()` would return, without removing it.
   */
  peek(): T | undefined {
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.byPriority[priority];
      if (bucket.length > 0) {
        return bucket[0]!;
      }
    }
    return undefined;
  }

  /**
   * Removes every item matching the predicate, returns them in
   * highest-priority-first order. Order of non-matching items is preserved.
   *
   * The predicate must not throw. Predicates that throw leave the queue in
   * a partially-modified state by design — we do not attempt atomicity here,
   * because a throwing predicate is a caller defect and silently rolling
   * back would hide it.
   */
  remove(predicate: (payload: T) => boolean): T[] {
    const removed: T[] = [];
    for (const priority of PRIORITY_ORDER) {
      const bucket = this.byPriority[priority];
      const kept: T[] = [];
      for (const item of bucket) {
        if (predicate(item)) {
          removed.push(item);
          this.totalCount--;
        } else {
          kept.push(item);
        }
      }
      this.byPriority[priority] = kept;
    }
    return removed;
  }

  /**
   * Removes and returns all items in highest-priority-first order.
   * After this call, the queue is empty but capacity is unchanged.
   */
  drain(): T[] {
    const drained: T[] = [];
    for (const priority of PRIORITY_ORDER) {
      for (const item of this.byPriority[priority]) {
        drained.push(item);
      }
      this.byPriority[priority] = [];
    }
    this.totalCount = 0;
    return drained;
  }

  get size(): number {
    return this.totalCount;
  }

  get capacity(): number {
    return this.maxSize;
  }

  get isFull(): boolean {
    return this.totalCount >= this.maxSize;
  }

  get isEmpty(): boolean {
    return this.totalCount === 0;
  }

  /**
   * Current item count at each priority level. Returns a fresh object per
   * call; mutating it does not affect the queue.
   */
  counts(): PriorityCounts {
    return {
      critical: this.byPriority.critical.length,
      high: this.byPriority.high.length,
      normal: this.byPriority.normal.length,
      low: this.byPriority.low.length,
    };
  }
}