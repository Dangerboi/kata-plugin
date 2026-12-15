/** The variable naming the test file(s) a `bun test` run was started for; a process it starts inherits it. */
export const FILE_VAR = "KATA_TEST_FILE";

/** The tag for a `bun test` command: its test files, joined, or undefined when it names none. */
export function fileTag(command: string[]): string | undefined {
  const files = command.filter(arg => arg.endsWith(".test.ts"));
  return files.length ? files.join(" ") : undefined;
}

/**
 * Names one process that outlived its run, as "<pid> <command line>" plus the file it started during. A daemon in a
 * worker's shared home keeps the tag of the file that started it, which need not be the file that left it running.
 * `vars` is the process's environment; without it (a `ps` listing cannot show one) the file is unknown.
 */
export function describeLeftover(pid: number | string, commandLine: string, vars?: string[]): string {
  if (!vars) return `${pid} ${commandLine} (test file unknown)`;
  const file = vars.find(entry => entry.startsWith(`${FILE_VAR}=`))?.slice(FILE_VAR.length + 1);
  // A command with several test files tags the process with all of them; which one it started during is not known.
  return `${pid} ${commandLine}${file ? ` (started during ${file.includes(" ") ? "one of: " : ""}${file})` : ""}`;
}

/** Whether a process environment belongs to the run whose throwaway root is `root`. */
export const inRoot = (vars: string[], root: string): boolean => vars.includes(`KATA_TEST_ROOT=${root}`);
