/**
 * Time of fn(2n) over time of fn(n), each the best of `reps` runs: about 2 for linear work and about 4 for quadratic.
 * A ratio does not depend on machine speed, and the best of several runs drops one-off pauses.
 */
export async function growth(fn: (n: number) => unknown, n: number, reps = 5): Promise<number> {
  const best = async (size: number) => {
    let min = Infinity;
    for (let i = 0; i < reps; i++) {
      const start = performance.now();
      await fn(size);
      min = Math.min(min, performance.now() - start);
    }
    return min;
  };
  await fn(Math.floor(n / 4));
  const base = Math.max(await best(n), 1);
  return (await best(2 * n)) / base;
}
