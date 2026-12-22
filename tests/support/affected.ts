import path from "node:path";

// Repo-relative paths (posix, no "./") whose change can alter what any test does without a test importing them: what CI
// installs and how it runs (bunfig.toml can preload code into every test, tests/timings.json deals the files to the slices and
// picks the ones that run alone), and the Kata version CI tests against (MINIMUM in
// core/kata-cli.ts). The runner's own code (tests/run.ts and everything it imports, such as the environment it scrubs) joins them in
// `selectAffected`.
const FORCE_ALL = new Set(["package.json", "bun.lock", "bunfig.toml", "scripts/vendor-core.ts", "core/kata-cli.ts", "tests/timings.json"]);
const forcesAll = (file: string) => FORCE_ALL.has(file) || file.startsWith(".github/") || /^tsconfig[^/]*\.json$/.test(path.posix.basename(file));
const SCANS_FOLDER = /\breaddirSync\b|\breaddir\(|\bGlob\b/;

const CODE = /\.(?:ts|tsx|js|mjs|cjs)$/;
const SUFFIXES = ["", ".ts", ".tsx", ".js", "/index.ts", "/index.js"];
const transpilers: Record<string, Bun.Transpiler> = {};
const importsOf = (file: string, text: string): string[] => {
  const loader = file.endsWith(".tsx") ? "tsx" : "ts";
  transpilers[loader] ??= new Bun.Transpiler({ loader });
  try { return transpilers[loader].scanImports(text).map(entry => entry.path); } catch { return []; }
};
// Relative code paths written as string literals (`"../core/node-host.ts"`), which tests hand to Bun.build or spawn.
const PATH_STRING = /["'`](\.{1,2}\/[^"'`\s]+?)["'`]/g;
const pathStringsOf = (text: string): string[] => [...text.matchAll(PATH_STRING)].map(match => match[1]!).filter(p => /\.(?:ts|tsx|js|mjs)$/.test(p) || !/\.[a-z]+$/i.test(p));

export type Selection = { all: string } | { selected: string[] };

// A change anywhere in plugins/<host>/ (a manifest, a hook script, a Python shim) also selects every test of tests/<host>/, whose folder is named after the plugin's.
// A Python test or helper under tests/<host>/ does the same: the TypeScript test that runs them names none of them.
const hostFolder = (file: string, root: "plugins" | "tests") => new RegExp(`^${root}/([^/]+)/`).exec(file)?.[1];

// Which of `candidates` a change can affect. `read` returns a repo file's text, or undefined when it does not exist.
// A candidate is affected when a changed file is in its closure, or when any file of that closure names a
// changed file by repo path or file name (tests spawn plugins and read Markdown, JSON and changelogs by path, which
// imports miss). The closure follows imports and also relative code-path string literals (resolved from the naming file's folder and from the repo root), which a test passes to
// Bun.build or a spawn without importing the module. A deleted file has no import to follow, so it matches by path text, or for code by its import
// specifier (`/name"`). Over-selecting is fine; selecting too little is the bug. Returns `all` with the reason when a
// changed file is one the selection cannot reason about. A candidate whose own source lists a folder (`readdirSync`,
// `readdir(`, `Glob`, `Bun.Glob`) reads every file in it without importing them, so it is always selected, also when
// it only lists its own scratch files and takes longer than most; a test that scans a folder is covered without being named here, provided the scan is in that test file's own source (a scan inside a helper it imports is not seen).
export function selectAffected(changed: string[], candidates: string[], read: (file: string) => string | undefined): Selection {
  const changedSet = new Set(changed);
  const needles = changed.flatMap(file => {
    const base = path.posix.basename(file);
    const stem = base.replace(/\.[^.]+$/, "");
    const deletedCode = CODE.test(file) && read(file) === undefined;
    return [file, base, ...(deletedCode ? [`/${stem}"`, `/${stem}'`, `/${stem}\``] : [])];
  });
  const texts = new Map<string, string | undefined>();
  const text = (file: string) => { if (!texts.has(file)) texts.set(file, read(file)); return texts.get(file); };
  const closureOf = (entry: string): Set<string> => {
    const seen = new Set<string>([entry]);
    const queue = [entry];
    for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
      if (!CODE.test(file)) continue;
      const source = text(file);
      if (source === undefined) continue;
      const dir = path.posix.dirname(file);
      for (const specifier of [...importsOf(file, source), ...pathStringsOf(source)]) {
        if (!specifier.startsWith(".")) continue;
        // Imports resolve from the file's folder; a path string may also be relative to the repo root, where tests run.
        const bases = new Set([path.posix.normalize(path.posix.join(dir, specifier)), path.posix.normalize(specifier)]);
        for (const base of bases) {
          const found = SUFFIXES.map(suffix => base + suffix).find(candidate => CODE.test(candidate) && text(candidate) !== undefined);
          if (found && !seen.has(found)) { seen.add(found); queue.push(found); }
        }
      }
    }
    return seen;
  };
  const runner = closureOf("tests/run.ts");
  const trigger = changed.find(file => forcesAll(file) || runner.has(file));
  if (trigger) return { all: `${trigger} changed` };
  const changedHosts = new Set(changed.map(file => hostFolder(file, "plugins") ?? (file.endsWith(".py") ? hostFolder(file, "tests") : undefined)).filter((host): host is string => host !== undefined));
  const selected = candidates.filter(candidate => {
    const folder = hostFolder(candidate, "tests");
    if (folder !== undefined && changedHosts.has(folder)) return true;
    if (SCANS_FOLDER.test(text(candidate) ?? "")) return true;
    const closure = [...closureOf(candidate)];
    return closure.some(file => changedSet.has(file) || needles.some(needle => text(file)?.includes(needle)));
  });
  return { selected };
}
