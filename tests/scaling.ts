/** How many times larger the big input is than the small one. */
const RATIO = 8;

/**
 * How fn's cost grows with its input: the exponent k in cost ~ size^k. About 1 for linear work and about 2 for quadratic.
 * Cost is this process's CPU time, which other load on the machine still inflates through shared caches and frequency.
 * Each rep times RATIO calls at n against one call at RATIO * n: linear work makes both samples the same length, so they
 * see the same contention, and their ratio is that rep's exponent. Each sample starts after a full collection. One
 * untimed pair of samples runs first so the JIT is warm, and the median of the `reps` exponents is returned: it ignores
 * a minority of reps disturbed in either direction but not a disturbance that hits most of them.
 */
export async function growth(fn: (n: number) => unknown, n: number, reps = 3): Promise<number> {
  const cost = async (calls: number, size: number) => {
    Bun.gc(true);
    const start = process.cpuUsage();
    for (let i = 0; i < calls; i++) await fn(size);
    const used = process.cpuUsage(start);
    return Math.max(used.user + used.system, 500);
  };
  const rep = async () => Math.log((await cost(1, RATIO * n)) / (await cost(RATIO, n))) / Math.log(RATIO);
  await rep();
  const exponents: number[] = [];
  for (let i = 0; i < reps; i++) exponents.push(await rep());
  exponents.sort((a, b) => a - b);
  return 1 + exponents[reps >> 1];
}

/**
 * The exponent `growth` must stay under for work to count as linear. Linear shapes read 0.96 to 1.16 idle and up to 1.24
 * with a busy loop on every CPU; quadratic rescans that slow the 8n run 3.4x read 1.35 to 1.43 and 4.5x read 1.47 to 1.54.
 */
export const LINEAR_EXPONENT_MAX = 1.3;
