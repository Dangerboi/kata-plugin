/**
 * How fn's cost grows with its input: the exponent k in cost ~ size^k, from runs at n and 8n. About 1 for linear work and
 * about 2 for quadratic. Cost is this process's CPU time, which other processes on a loaded machine do not add to. Each run
 * starts after a full collection, so garbage left by an earlier run is not charged to it; the two sizes run in turn and each
 * keeps its best of `reps`.
 */
export async function growth(fn: (n: number) => unknown, n: number, reps = 5): Promise<number> {
  const cost = async (size: number) => {
    Bun.gc(true);
    const start = process.cpuUsage();
    await fn(size);
    const used = process.cpuUsage(start);
    return used.user + used.system;
  };
  await fn(n);
  let small = Infinity, large = Infinity;
  for (let i = 0; i < reps; i++) {
    small = Math.min(small, await cost(n));
    large = Math.min(large, await cost(8 * n));
  }
  return Math.log(large / Math.max(small, 500)) / Math.log(8);
}
