/// <reference types="bun" />
// `bun run check:changelog`: the `####` area headings under each plugin changelog's `## [Unreleased]` types are on the list docs/development.md ("Changelog", Area) gives, in that order. Released sections are not checked.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGINS } from "./plugins";

const AREA_MARK = "- **Area:**";
const ORDER_MARK = "in this order: ";
const ORDER_END = ". Add a heading";

/** The ordered area names from the Area bullet; throws when the bullet cannot be parsed. */
export function parseAreas(doc: string): string[] {
	const bullet = doc.split("\n").find((line) => line.startsWith(AREA_MARK));
	const start = bullet?.indexOf(ORDER_MARK) ?? -1;
	const end = bullet?.indexOf(ORDER_END) ?? -1;
	if (!bullet || start < 0 || end < start) {
		throw new Error(`docs/development.md: cannot find the changelog area list (a "${AREA_MARK}" bullet with "${ORDER_MARK}…${ORDER_END}")`);
	}
	let depth = 0;
	let flat = "";
	for (const ch of bullet.slice(start + ORDER_MARK.length, end)) {
		if (ch === "(") depth++;
		else if (ch === ")") depth--;
		else if (depth === 0) flat += ch;
	}
	const names = flat.split(",").map((name) => name.trim());
	if (depth !== 0 || names.length < 2 || names.some((name) => !/^[A-Z][A-Za-z ]*$/.test(name))) {
		throw new Error(`docs/development.md: the changelog area list does not parse into names (got ${JSON.stringify(names)})`);
	}
	return names;
}

/** `file:line: message` for each area heading of the Unreleased section that is unlisted, repeated or out of order, or a missing Unreleased section. */
export function checkChangelog(file: string, text: string, areas: string[]): string[] {
	const errors: string[] = [];
	let inUnreleased = false;
	let found = false;
	let fence: { char: string; length: number; line: number } | undefined;
	let last = -1;
	text.split("\n").forEach((line, index) => {
		const at = `${file}:${index + 1}`;
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			// CommonMark: a fence closes on the same character, at least as long as the opening one, with nothing after it.
			if (marker && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
			return;
		}
		if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) { fence = { char: marker[1][0], length: marker[1].length, line: index + 1 }; return; }
		if (line.startsWith("## ")) {
			inUnreleased = line.startsWith("## [Unreleased]");
			if (/^## \[?Unreleased/i.test(line)) {
				if (inUnreleased) found = true;
				else errors.push(`${at}: write the heading as "## [Unreleased]"`);
			}
			last = -1;
		} else if (inUnreleased && line.startsWith("### ")) {
			last = -1;
		} else if (inUnreleased && line.startsWith("#### ")) {
			const name = line.slice(5).trim();
			const position = areas.indexOf(name);
			if (position < 0) errors.push(`${at}: "#### ${name}" is not on the area list in docs/development.md`);
			else if (position === last) errors.push(`${at}: "#### ${name}" appears twice under one type`);
			else if (position < last) errors.push(`${at}: "#### ${name}" comes after "#### ${areas[last]}"; the list order is ${areas.join(", ")}`);
			else last = position;
		}
	});
	if (fence) errors.push(`${file}:${fence.line}: this code fence is never closed`);
	if (!found) errors.push(`${file}:1: no "## [Unreleased]" section`);
	return errors;
}

/** Every plugin's changelog under `root`, checked against the list in `root`'s docs/development.md. */
export function checkRoot(root: string, folders: string[] = [...Object.values(PLUGINS).map((plugin) => plugin.folder), "infinitary"]): string[] {
	const areas = parseAreas(readFileSync(join(root, "docs/development.md"), "utf8"));
	const errors: string[] = [];
	for (const folder of folders) {
		const file = join("plugins", folder, "CHANGELOG.md");
		if (existsSync(join(root, file))) errors.push(...checkChangelog(file, readFileSync(join(root, file), "utf8"), areas));
		else errors.push(`${file}:1: missing changelog`);
	}
	return errors;
}

if (import.meta.main) {
	let errors: string[];
	try {
		errors = checkRoot(process.argv[2] ?? join(import.meta.dir, ".."));
	} catch (error) {
		console.error((error as Error).message);
		process.exit(1);
	}
	for (const error of errors) console.error(error);
	if (errors.length) process.exit(1);
}
