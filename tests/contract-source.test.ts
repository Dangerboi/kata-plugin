import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { v2Fixture } from "./v2-fixture";

const { cwd, host } = v2Fixture();
afterEach(() => { delete process.env.KATA_CONTRACT_SOURCE; });

test("a custom contract file's text is the contract section, and unset or blank keeps Kata's own", async () => {
	const text = "Custom contract fixture for the host";
	writeFileSync(path.join(cwd, "custom-contract.md"), text);
	const section = async (value?: string) => {
		if (value === undefined) delete process.env.KATA_CONTRACT_SOURCE;
		else process.env.KATA_CONTRACT_SOURCE = value;
		const app = host();
		await app.event("session_start");
		await app.contractReady;
		const prompt = (await app.event("before_agent_start", { systemPrompt: ["base"] })).systemPrompt.join("\n");
		expect(app.notices.filter((notice: any[]) => notice[1] === "warning")).toEqual([]);
		return /<kata_contract>\n([\s\S]*?)\n<\/kata_contract>/.exec(prompt)?.[1];
	};
	expect(await section(" custom-contract.md ")).toBe(text);
	expect(await section(path.join(cwd, "custom-contract.md"))).toBe(text);
	const builtIn = await section();
	expect(builtIn).toBeTruthy();
	expect(builtIn).not.toContain(text);
	expect(await section("   ")).toBe(builtIn);
});

test("a source Kata refuses gives one warning naming the source and Kata's reason, and a stub that points at the source", async () => {
	mkdirSync(path.join(cwd, "a-folder"));
	process.env.KATA_CONTRACT_SOURCE = "a-folder";
	const app = host();
	await app.event("session_start");
	await app.contractReady;
	const first = await app.event("before_agent_start", { systemPrompt: [] });
	await app.event("before_agent_start", { systemPrompt: [] });
	const warnings = app.notices.filter((notice: any[]) => notice[1] === "warning").map((notice: any[]) => String(notice[0]));
	expect(warnings).toHaveLength(1);
	expect(warnings[0]).toContain("`a-folder`");
	expect(warnings[0]).toContain("regular UTF-8 text file");
	expect(warnings[0]).not.toContain("Kata contract was unavailable");
	const stub = first.systemPrompt.join("\n");
	expect(stub).toContain("a-folder");
	expect(stub).toContain("regular UTF-8 text file");
	expect(stub).not.toContain("quickstart --format contract");
});

test("missing source warns once even when a failed fetch is retried", async () => {
	process.env.KATA_CONTRACT_SOURCE = "missing.md";
	const app = host({ before: (args: string[]) => args[0] === "agent-contract-hook"
		? { code: 1, stdout: "", stderr: "contract fetch failed" } : undefined });
	await app.event("session_start");
	await app.contractReady;
	await app.event("before_agent_start", { systemPrompt: [] });
	await app.event("before_agent_start", { systemPrompt: [] });
	expect(app.calls.filter((args: string[]) => args[0] === "agent-contract-hook").length).toBeGreaterThan(1);
	expect(app.calls.filter((args: string[]) => args[0] === "agent-contract-hook").every((args: string[]) => args[2] === "missing.md")).toBe(true);
	const warnings = app.notices.filter((notice: any[]) => notice[1] === "warning").map((notice: any[]) => String(notice[0]));
	expect(warnings.filter(text => text.includes("does not exist"))).toEqual(["Kata contract source `missing.md` does not exist; Kata uses its built-in contract."]);
	expect(warnings.filter(text => !text.includes("does not exist"))).toHaveLength(1);
});
