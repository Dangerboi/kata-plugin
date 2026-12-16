import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRoot, parseAreas } from "../../scripts/check-changelog-areas";

const DOC = "- **Area:** inside each type, in this order: Requirements (Kata, host versions), Install and update, Plans (the `todo` tool, parents), Delegates. Add a heading only when needed.\n";
const roots: string[] = [];

function repo(changelog: string, doc = DOC): string {
	const root = mkdtempSync(join(tmpdir(), "changelog-areas-"));
	roots.push(root);
	mkdirSync(join(root, "docs"));
	mkdirSync(join(root, "plugins/host"), { recursive: true });
	writeFileSync(join(root, "docs/development.md"), doc);
	writeFileSync(join(root, "plugins/host/CHANGELOG.md"), changelog);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("changelog area headings", () => {
	test("a heading that is not on the list fails with its line", () => {
		const root = repo("# Changelog\n\n## [Unreleased]\n\n### Added\n\n#### Plans\n\n- a\n\n#### Session\n\n- b\n");
		expect(checkRoot(root, ["host"])).toEqual([expect.stringMatching(/^plugins\/host\/CHANGELOG\.md:11: .*Session/)]);
	});

	test("a listed heading out of order fails, and the order restarts under each type", () => {
		const root = repo("## [Unreleased]\n\n### Added\n\n#### Delegates\n\n#### Plans\n\n### Fixed\n\n#### Plans\n\n#### Delegates\n");
		expect(checkRoot(root, ["host"])).toEqual([expect.stringMatching(/CHANGELOG\.md:7: .*Plans.*after.*Delegates/)]);
	});

	test("a released section may hold old headings", () => {
		const root = repo("## [Unreleased]\n\n### Added\n\n#### Plans\n\n## [1.0.0] - 2026-01-01\n\n### Added\n\n#### Session\n\n#### Hooks\n");
		expect(checkRoot(root, ["host"])).toEqual([]);
	});

	test("a repeated heading under one type fails", () => {
		const root = repo("## [Unreleased]\n\n### Added\n\n#### Plans\n\n#### Plans\n");
		expect(checkRoot(root, ["host"])).toEqual([expect.stringMatching(/CHANGELOG\.md:7: .*twice/)]);
	});

	test("a missing or unbracketed Unreleased section fails, and fenced headings are ignored", () => {
		expect(checkRoot(repo("## [1.0.0] - 2026-01-01\n"), ["host"])).toEqual([expect.stringMatching(/no "## \[Unreleased\]"/)]);
		expect(checkRoot(repo("## Unreleased\n\n### Added\n\n#### Plans\n"), ["host"])).toEqual([
			expect.stringMatching(/CHANGELOG\.md:1: write the heading/),
			expect.stringMatching(/no "## \[Unreleased\]"/),
		]);
		expect(checkRoot(repo("## [Unreleased]\n\n```md\n## Unreleased\n```\n"), ["host"])).toEqual([]);
	});

	test("a fence closes only on the same character and at least as many of it; an unclosed one is an error", () => {
		expect(checkRoot(repo("## [Unreleased]\n\n````md\n```\n## Unreleased\n````\n"), ["host"])).toEqual([]);
		expect(checkRoot(repo("## [Unreleased]\n\n~~~\n```\n## Unreleased\n~~~\n"), ["host"])).toEqual([]);
		expect(checkRoot(repo("## [Unreleased]\n\n```md\n#### Nope\n"), ["host"])).toEqual([expect.stringMatching(/CHANGELOG\.md:3: .*never closed/)]);
	});

	test("a plugin without a changelog fails", () => {
		expect(checkRoot(repo("## [Unreleased]\n"), ["host", "gone"])).toEqual([expect.stringMatching(/plugins\/gone\/CHANGELOG\.md:1: missing/)]);
	});

	test("an Area bullet that cannot be parsed throws", () => {
		expect(() => checkRoot(repo("## [Unreleased]\n", "- **Area:** reworded\n"))).toThrow(/area list/);
		expect(() => parseAreas("nothing")).toThrow();
	});

	test("the repo's own changelogs pass against its own list", () => {
		expect(parseAreas(readFileSync("docs/development.md", "utf8"))).toContain("Install and update");
		expect(checkRoot(".")).toEqual([]);
	});
});
