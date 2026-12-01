/**
 * How fn's cost grows with its input: the exponent k in cost ~ size^k. About 1 for linear work and about 2 for quadratic.
 * Cost is this process's CPU time. Each rep times 8 calls at n against one call at 8n: both samples do the same total
 * amount of linear work, so they last about as long and see the same contention, and the ratio of the two is that rep's
 * growth. Each sample starts after a full collection. The median over `reps` is returned, so one disturbed rep moves
 * nothing.
 */
export async function growth(fn: (n: number) => unknown, n: number, reps = 5): Promise<number> {
  const cost = async (calls: number, size: number) => {
    Bun.gc(true);
    const start = process.cpuUsage();
    for (let i = 0; i < calls; i++) await fn(size);
    const used = process.cpuUsage(start);
    return Math.max(used.user + used.system, 500);
  };
  await fn(n);
  const exponents: number[] = [];
  for (let i = 0; i < reps; i++) {
    const small = await cost(8, n);
    const large = await cost(1, 8 * n);
    exponents.push(Math.log(large / small) / Math.log(8));
  }
  exponents.sort((a, b) => a - b);
  return 1 + exponents[reps >> 1];
}

/** The exponent `growth` must stay under for work to count as linear. */
export const LINEAR_EXPONENT_MAX = 1.5;
