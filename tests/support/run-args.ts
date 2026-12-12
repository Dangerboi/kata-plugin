import path from "node:path";

/**
 * The test files the runner's arguments name, when every argument is a test file or a test folder below `tests/`, so a
 * list of folders runs in the pool. Any other list (one with a `bun test` flag, a path filter such as `delegates`,
 * `tests` itself or a path that does not exist) stays as written: `bun test` reads a whole list either as paths or as
 * filters, so rewriting part of one would change what the rest means.
 */
export function testArguments(args: string[], allTests: string[], cwd: string): string[] {
  const files: string[] = [];
  for (const arg of args) {
    const relative = `./${path.relative(cwd, path.resolve(cwd, arg)).split(path.sep).join("/")}`;
    const named = allTests.includes(relative) ? [relative] : relative.startsWith("./tests/") ? allTests.filter(file => file.startsWith(`${relative}/`)) : [];
    if (!named.length) return args;
    files.push(...named);
  }
  return [...new Set(files)];
}
