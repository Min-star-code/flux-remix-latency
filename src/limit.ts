/** Concurrency limiter: at most `max` tasks run at once; the rest wait in FIFO order. */
export function createLimiter(max: number) {
  if (!Number.isInteger(max) || max < 1) throw new Error("max must be a positive integer");
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (active >= max) return;
    const start = queue.shift();
    if (start) {
      active++;
      start();
    }
  };

  return function limit<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push(() => {
        fn()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          });
      });
      next();
    });
  };
}
