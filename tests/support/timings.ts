// tests/timings.json records each test file's seconds on a CI runner (4 workers per job), keyed as `tests/<folder>/<name>.test.ts`,
// and lists under "quiet" the files that time races against a busy CPU. The pool starts the longest files first, so its last
// jobs are short, and a slice is dealt by the same times. A file without a recorded time counts as the median.
export interface Timings {
  secondsOf: (file: string) => number;
  quiet: Set<string>;
}

// `allTests` and the returned `quiet` name files as the runner does (`./tests/...`). Throws on a malformed file, and on a name
// with no test file behind it: a renamed file would otherwise lose its time or its quiet run without a word.
export function parseTimings(text: string, allTests: string[]): Timings {
  const fail = (why: string): never => { throw new Error(`tests/timings.json ${why}.`); };
  let data: unknown;
  try { data = JSON.parse(text); } catch (error) { fail(`is not JSON (${(error as Error).message})`); }
  if (typeof data !== "object" || data === null || Array.isArray(data)) fail("is not an object");
  const { quiet = [], ...recorded } = data as Record<string, unknown>;
  if (!Array.isArray(quiet) || !quiet.every(file => typeof file === "string")) fail('has a "quiet" that is not a list of file names');
  const untimed = Object.entries(recorded).filter(([, seconds]) => typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0);
  if (untimed.length) fail(`records no number of seconds for ${untimed.map(([file]) => file).join(", ")}`);
  const known = new Set(allTests);
  const gone = [...new Set([...Object.keys(recorded), ...quiet as string[]])].filter(file => !known.has(`./${file}`));
  if (gone.length) fail(`names test files that do not exist: ${gone.join(", ")}`);
  const seconds = recorded as Record<string, number>;
  const sorted = Object.values(seconds).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 1;
  return { secondsOf: file => seconds[file.replace(/^\.\//, "")] ?? median, quiet: new Set((quiet as string[]).map(file => `./${file}`)) };
}

export const slowFirst = (files: string[], { secondsOf }: Timings): string[] => [...files].sort((a, b) => secondsOf(b) - secondsOf(a) || (a < b ? -1 : 1));

// Slice `shard` (from 1) of `shards`: longest first, each file goes to the slice with the least recorded seconds so far (the
// lower slice number on a tie), so every file lands in exactly one slice. A quiet file keeps the whole runner to itself: it
// holds its slice for about the seconds it took beside three other files, where a pooled file holds a quarter of that, so it
// is dealt four times as heavy. A file counts at least one second (its process start), so the files recorded as instant
// spread over the slices.
export function dealSlice(files: string[], timings: Timings, shard: number, shards: number): string[] {
  const dealt = (file: string) => Math.max(timings.secondsOf(file), 1) * (timings.quiet.has(file) ? 4 : 1);
  const load = Array.from({ length: shards }, () => 0);
  return [...files].sort((a, b) => dealt(b) - dealt(a) || (a < b ? -1 : 1)).filter(file => {
    const lightest = load.indexOf(Math.min(...load));
    load[lightest]! += dealt(file);
    return lightest === shard - 1;
  });
}
