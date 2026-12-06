/// <reference types="bun" />
// `bun run check:docs`: every Markdown page in git carries the frontmatter docs/development.md ("Docs and skills") asks for.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PAGE_KEYS = ["type", "title", "description", "generated"];
const FOLDER_TYPES: Record<string, string> = {
	"docs/tutorials/": "Tutorial",
	"docs/how-to/": "Guide",
	"docs/reference/": "Reference",
	"docs/explanation/": "Explanation",
};
const TYPES = new Set(Object.values(FOLDER_TYPES));
const UNMARKED: Record<string, true> = { "README.md": true, "CHANGELOG.md": true, "AGENTS.md": true };

const files = execFileSync("git", ["ls-files", "-z", "*.md"], { encoding: "utf8" }).split("\0").filter(Boolean);
const skillDirs = files.filter((f) => basename(f) === "SKILL.md").map((f) => f.slice(0, -"SKILL.md".length));

function basename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

function needsFrontmatter(path: string): boolean {
	if (UNMARKED[basename(path)] || path.startsWith(".github/")) return false;
	return basename(path) === "SKILL.md" || !skillDirs.some((dir) => path.startsWith(dir));
}

// Returns the raw frontmatter and the body after it, or undefined when the file does not open with one.
function split(text: string): { raw: string; body: string } | undefined {
	if (!text.startsWith("---\n")) return undefined;
	const end = text.indexOf("\n---\n", 3);
	if (end < 0) return undefined;
	return { raw: text.slice(4, end + 1), body: text.slice(end + 5) };
}

function checkGenerated(value: unknown, raw: string, problems: string[]): void {
	const generated = value as { by?: unknown; at?: unknown } | undefined;
	if (typeof generated !== "object" || generated === null) return void problems.push("generated must be { by, at }");
	const { by, at } = generated;
	if (typeof by !== "string" || !/^(human:\S.*|[^/\s]+\/\S+)$/.test(by)) problems.push("generated.by must be <tool>/<model> or human:<name>");
	if (typeof at !== "string" || !/at: "/.test(raw) || !at.endsWith("Z") || Number.isNaN(Date.parse(at))) problems.push('generated.at must be a quoted UTC timestamp, such as "2026-12-04T08:00:00Z"');
}

// title and description take no quotation marks and no ": ", so YAML needs no quoting.
function checkPlain(raw: string, key: string, problems: string[]): void {
	const line = raw.split("\n").find((l) => l.startsWith(`${key}:`));
	const value = line?.slice(key.length + 1).trim() ?? "";
	if (value.includes('"') || value.startsWith("'") || value.includes(": ")) problems.push(`${key} must be plain text: no quotation marks and no colon followed by a space`);
}

function checkPage(path: string, data: Record<string, unknown>, raw: string, body: string, problems: string[]): void {
	const keys = Object.keys(data);
	if (keys.join() !== PAGE_KEYS.join()) problems.push(`keys must be ${PAGE_KEYS.join(", ")} in that order, found ${keys.join(", ") || "none"}`);
	const folder = Object.keys(FOLDER_TYPES).find((dir) => path.startsWith(dir));
	const want = folder ? FOLDER_TYPES[folder] : undefined;
	if (want ? data.type !== want : !TYPES.has(data.type as string)) problems.push(`type must be ${want ?? [...TYPES].join(", ")}, found ${String(data.type)}`);
	for (const key of ["title", "description"]) {
		if (typeof data[key] !== "string" || !data[key]) problems.push(`${key} must be a non-empty string`);
		else checkPlain(raw, key, problems);
	}
	if (typeof data.description === "string" && data.description.length > 280) problems.push(`description is ${data.description.length} characters, over 280`);
	const h1 = /^# (.+)$/m.exec(body)?.[1]?.trim();
	if (h1 && data.title === h1) problems.push("title repeats the H1: name the page for an index or a search result");
	checkGenerated(data.generated, raw, problems);
}

function checkSkill(data: Record<string, unknown>, raw: string, problems: string[]): void {
	if (Object.keys(data).slice(0, 2).join() !== "name,description") problems.push("name and description must come first");
	const metadata = data.metadata as Record<string, unknown> | undefined;
	if (typeof metadata !== "object" || metadata === null) return void problems.push("metadata must hold type, status and generated");
	if (metadata.type !== "Skill") problems.push("metadata.type must be Skill");
	if (!["draft", "stable", "deprecated"].includes(metadata.status as string)) problems.push("metadata.status must be draft, stable or deprecated");
	if ("title" in data || "title" in metadata) problems.push("a SKILL.md takes no title");
	checkGenerated(metadata.generated, raw, problems);
}

const failures: string[] = [];
let checked = 0;
for (const path of files.filter(needsFrontmatter)) {
	checked++;
	const problems: string[] = [];
	const parts = split(readFileSync(path, "utf8"));
	if (!parts) problems.push("no frontmatter: the file must open with a --- block");
	else {
		let data: unknown;
		try {
			data = Bun.YAML.parse(parts.raw);
		} catch (error) {
			problems.push(`frontmatter is not valid YAML: ${(error as Error).message}`);
		}
		if (data !== undefined) {
			if (typeof data !== "object" || data === null || Array.isArray(data)) problems.push("frontmatter must be a YAML mapping");
			else if (basename(path) === "SKILL.md") checkSkill(data as Record<string, unknown>, parts.raw, problems);
			else checkPage(path, data as Record<string, unknown>, parts.raw, parts.body, problems);
		}
	}
	for (const problem of problems) failures.push(`${path}: ${problem}`);
}
if (failures.length) {
	for (const failure of failures) console.error(failure);
	console.error('docs/development.md ("Docs and skills") gives the rule.');
	process.exit(1);
}
console.log(`${checked} Markdown pages carry their frontmatter.`);
