/**
 * Tiny promise concurrency limiter. Only wraps the actual I/O calls (never the
 * recursion itself), so deep trees can't deadlock waiting on their own parents.
 */
export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>;

export function createLimiter(concurrency: number): Limiter {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  let active = 0;
  const queue: Array<() => void> = [];

  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active < concurrency) {
      active++;
    } else {
      // The slot is handed over directly by the finishing task (no increment here),
      // so `active` can never exceed `concurrency`.
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    try {
      return await fn();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}
