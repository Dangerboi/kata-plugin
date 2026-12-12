import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Every plugins/<name>/src is an importer: the core modules it reaches (through "../core/<module>") are copied to plugins/<name>/core, so each plugin folder
// ships self-contained. The Claude Code mod runtime has no Node and keeps its own copies there too; it never imports the Node host.
// publish-pi.yml runs this file with plain `node`, which only strips types: keep it erasable (no enums, no parameter properties).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const check = process.argv.includes("--check");
const GENERATED = "// Generated from core/";
const marker = (name: string) => `${GENERATED}${name}; edit there.\n`;
const coreDir = path.join(root, "core");
const core = new Set(readdirSync(coreDir).filter(name => name.endsWith(".ts")));
const pluginsDir = path.join(root, "plugins");
const targets = readdirSync(pluginsDir, { withFileTypes: true })
	.filter(entry => entry.isDirectory() && existsSync(path.join(pluginsDir, entry.name, "src")))
	.map(entry => ({ dir: `plugins/${entry.name}/core`, importer: `plugins/${entry.name}/src` }))
	.sort((a, b) => (a.dir < b.dir ? -1 : 1));

const SPECIFIER = /(?:from|import\s*\(?)\s*["'](\.[^"']*)["']/g;
const sourcesIn = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
		const file = path.join(dir, entry.name);
		return entry.isFile() && /\.tsx?$/.test(entry.name) && !readFileSync(file, "utf8").startsWith(GENERATED) ? [file] : [];
	});
const importsOf = (file: string) => [...readFileSync(file, "utf8").matchAll(SPECIFIER)].map(match => ({ specifier: match[1], resolved: path.resolve(path.dirname(file), match[1].replace(/\.ts$/, "")) }));
const isFile = (file: string) => existsSync(file) && statSync(file).isFile();
const resolves = (resolved: string) => ["", ".ts", ".tsx", ".js", ".mjs", ".json"].some(ext => isFile(resolved + ext)) || isFile(path.join(resolved, "index.ts"));

function reached(target: { dir: string; importer: string }): string[] {
	const seen = new Set<string>();
	const visit = (resolved: string) => {
		const name = path.basename(resolved) + ".ts";
		if (!core.has(name) || seen.has(name)) return;
		seen.add(name);
		for (const next of importsOf(path.join(coreDir, name))) if (path.dirname(next.resolved) === coreDir) visit(next.resolved);
	};
	const here = path.join(root, target.dir);
	const dir = path.join(root, target.importer);
	if (!existsSync(dir)) return [];
	for (const file of sourcesIn(dir)) {
		for (const next of importsOf(file)) {
			if (path.dirname(next.resolved) === here && core.has(path.basename(next.resolved) + ".ts")) visit(next.resolved);
			else if (!resolves(next.resolved)) throw new Error(`${path.relative(root, file)} imports ${next.specifier}, which is no file${path.dirname(next.resolved) === here ? " in the plugin folder and no core module" : ""}.`);
		}
	}
	return [...seen].sort();
}

for (const target of targets) {
	const dir = path.join(root, target.dir);
	const modules = reached(target);
	if (!check) mkdirSync(dir, { recursive: true });
	for (const name of modules) {
		const copy = path.join(dir, name);
		if (existsSync(copy) && !readFileSync(copy, "utf8").startsWith(GENERATED)) throw new Error(`${target.dir}/${name} is hand-written and shares its name with core/${name}; rename one of them.`);
		const wanted = marker(name) + readFileSync(path.join(coreDir, name), "utf8");
		if (!check) writeFileSync(copy, wanted);
		else if (!existsSync(copy) || readFileSync(copy, "utf8") !== wanted) throw new Error(`${target.dir}/${name} is stale; run bun run build:plugins.`);
	}
	for (const name of (existsSync(dir) ? readdirSync(dir) : []).filter(name => name.endsWith(".ts") && !modules.includes(name))) {
		if (!readFileSync(path.join(dir, name), "utf8").startsWith(GENERATED)) continue;
		if (check) throw new Error(`${target.dir}/${name} is a generated copy no file reaches any more; run bun run build:plugins.`);
		rmSync(path.join(dir, name));
	}
}
console.log(check ? "Vendored plugin sources match." : "Vendored shared core into self-contained plugin directories.");
