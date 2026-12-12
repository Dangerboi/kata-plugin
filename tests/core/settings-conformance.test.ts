import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CORE_ENV, HOSTS, INTERNAL_ENV, SETTINGS, TRANSCRIPT_ENV, defaultOf, readSetting, settingByName, settingsOf, settingsReport, varsOf, type HostId, type Setting } from "../../core/platform";
import { resolveSettings as claude } from "../../plugins/claude-code/src/settings";
import { resolveSettings as omp } from "../../plugins/oh-my-pi/src/settings";
import { resolveSettings as opencode } from "../../plugins/opencode/src/settings";
import { resolveSettings as dsh } from "../../plugins/dsh/src/settings";
import { piSetting } from "../../plugins/pi/src/kata";

// Every host's settings through its own resolver, against an oracle that reads only the registry's order, vars, accepts and default.
type Raw = unknown;
type Case = { options?: Record<string, Raw>; vars?: Record<string, string> };
type Outcome = { value: boolean | string; sources: Partial<Record<string, string>>; unreadable: number };

const clean = (list: string[]) => list.filter(text => /is not on\/off|must be text/.test(text));

// What each host's resolver exposes directly; any other setting of the host reaches the core through `env(variable)`.
const FIELDS: Partial<Record<HostId, Record<string, (settings: any) => boolean | string>>> = {
	claude: { executable: s => s.executable, debugFile: s => s.debugFile ?? "", contract: s => s.contractOption, liveInbox: s => s.liveInbox, sessionInbox: s => s.sessionInbox, refLinks: s => s.refLinks, workflowItems: s => s.workflowItems },
	omp: { liveInbox: s => s.liveInbox, sessionInbox: s => s.sessionInbox },
	opencode: { executable: s => s.executable, debugFile: s => s.debugFile ?? "" },
	dsh: { executable: s => s.executable, debugFile: s => s.debugFile ?? "", contract: s => s.contract, liveInbox: s => s.liveInbox, todoTool: s => s.todoTool, subagentTool: s => s.subagentTool },
};

function drive(host: HostId, setting: Setting, { options, vars = {} }: Case): Outcome {
	const fallback = defaultOf(setting, host);
	if (host === "pi") {
		const reading = piSetting(setting.name, vars);
		const report = settingsReport("pi", { variable: name => vars[name] });
		return { value: reading.value, sources: report.sources, unreadable: clean(reading.warnings).length };
	}
	const settings: any = host === "claude" ? claude(options, new Map(Object.entries(vars)))
		: host === "omp" ? omp(options ?? {}, vars)
		: host === "opencode" ? opencode(options, vars)
		: dsh(options, vars);
	const report = host === "omp" ? settings.report() : settings;
	const field = FIELDS[host]?.[setting.name];
	let value: boolean | string;
	if (field) value = field(settings);
	else {
		const answered = settings.env(setting.env);
		value = answered === undefined ? fallback : setting.kind === "switch" ? answered === "on" : answered;
	}
	return { value, sources: report.sources, unreadable: clean(report.warnings).length };
}

// The oracle: candidates from the registry's order, the first (or, for `either-off`, an off one) decides.
function expected(setting: Setting, host: HostId, { options, vars = {} }: Case): { value: boolean | string; source: string | undefined; unreadable: number } {
	const { option, order = "option" } = setting.hosts[host]!;
	const fallback = defaultOf(setting, host);
	let unreadable = 0;
	const read = (raw: Raw, isOption: boolean): boolean | string | undefined => {
		if (raw === undefined || raw === null) return undefined;
		if (setting.kind === "text") {
			if (typeof raw !== "string") { if (isOption) unreadable++; return undefined; }
			return raw.trim() || (!isOption && order === "variable") ? raw.trim() : undefined;
		}
		if (typeof raw === "boolean") return raw;
		const word = String(raw).trim().toLowerCase();
		if (!word) return undefined;
		if (["1", "true", "on", "yes", ...setting.accepts ?? []].includes(word)) return true;
		if (["0", "false", "off", "no"].includes(word)) return false;
		unreadable++;
		return undefined;
	};
	const fromOption = option !== undefined && options && option in options ? [{ source: "option", value: read(options[option], true) }] : [];
	const fromVars = varsOf(setting, host).map(name => ({ source: `env:${name}`, value: read(vars[name], false) }));
	const found = (order === "variable" ? [...fromVars, ...fromOption] : [...fromOption, ...fromVars]).filter(c => c.value !== undefined);
	const winner = order === "either-off" ? found.find(c => c.value === false) ?? found[0] : found[0];
	const value = winner?.value ?? fallback;
	return { value, source: winner && value !== fallback ? winner.source : undefined, unreadable };
}

const SWITCH_WORDS = ["on", "off", " OFF ", "0", "no", "Yes", "1", "true", "false", "disable", "", "  "];
const TEXT_WORDS = ["x", " y ", "", "  "];

function cases(setting: Setting, host: HostId): Case[] {
	const { option } = setting.hosts[host]!;
	const names = varsOf(setting, host);
	const words = setting.kind === "switch" ? [...SWITCH_WORDS, ...setting.accepts ?? []] : TEXT_WORDS;
	const optionValues: Raw[] = setting.kind === "switch" ? [true, false, "off", "yes", "disable", 5, ""] : ["opt", " opt ", "", 5, ["x"]];
	const out: Case[] = [{}];
	for (const word of words) for (const name of names) out.push({ vars: { [name]: word } });
	if (names.length > 1) out.push({ vars: Object.fromEntries(names.map((name, i) => [name, `v${i}`])) });
	if (option) {
		for (const value of optionValues) out.push({ options: { [option]: value } });
		for (const value of optionValues) for (const word of words.slice(0, 5)) out.push({ options: { [option]: value }, vars: { [names[0]!]: word } });
	}
	return out;
}

// A setting is driven only where the host's resolver reaches it (pi's reads every setting it has).
const DRIVEN: HostId[] = ["claude", "omp", "opencode", "dsh", "pi"];
const REACHED = (host: HostId, setting: Setting) => host === "pi" || !!FIELDS[host]?.[setting.name] || !!(setting.env && setting.hosts[host]?.option);

for (const host of DRIVEN) {
	test(`${host}: every registry setting reads like the registry says`, () => {
		let checked = 0;
		for (const setting of settingsOf(host)) {
			if (!REACHED(host, setting)) continue;
			for (const scenario of cases(setting, host)) {
				const want = expected(setting, host, scenario);
				const got = drive(host, setting, scenario);
				const at = `${host} ${setting.name} ${JSON.stringify(scenario)}`;
				expect(got.value, at).toBe(want.value);
				expect(got.sources[setting.name], at).toBe(want.source);
				expect(got.unreadable, at).toBe(want.unreadable);
				checked++;
			}
		}
		expect(checked).toBeGreaterThan(100);
	});
}

test("omp's KATA_OMP_LIVE_INBOX=0 beats a stored liveInbox: true, and the status says which won", () => {
	const settings = omp({ liveInbox: true }, { KATA_OMP_LIVE_INBOX: "0" });
	expect(settings.liveInbox).toBe(false);
	expect(settings.report()).toEqual({ sources: { liveInbox: "env:KATA_OMP_LIVE_INBOX" }, warnings: [] });
	const reversed = omp({ liveInbox: false }, { KATA_OMP_LIVE_INBOX: "1" });
	expect(reversed.liveInbox).toBe(true);
	expect(reversed.report().warnings).toEqual(['KATA_OMP_LIVE_INBOX="1" wins over the liveInbox option']);
});

test("a stored option beats a variable on Claude Code, and says so when they differ", () => {
	const settings = claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", "/b"]]));
	expect(settings.executable).toBe("/a");
	expect(settings.warnings).toEqual(['kataExecutable option wins over KATA_CLAUDE_EXECUTABLE="/b"']);
	expect(settings.sources.executable).toBe("option");
});

test("Claude Code's contract defaults to off, dsh's to on, and a contractSource under an off contract warns", () => {
	expect(claude({}, new Map()).contractOption).toBe(false);
	expect(claude({ contract: true }, new Map()).contractOption).toBe(true);
	expect(dsh({}, {}).contract).toBe(true);
	expect(claude({ contractSource: "a.md" }, new Map()).warnings).toEqual(["the contractSource option is set but the contract option is off; nothing reads it"]);
	expect(claude({}, new Map([["KATA_CONTRACT_SOURCE", "b.md"]])).warnings).toEqual([]);
	expect(claude({ contractSource: "a.md", contract: true }, new Map()).warnings).toEqual([]);
});

test("KATA_REF_GUARD=block reads as on without a warning, and KATA_REF_GUARD=\"disable\" gives one warning, on every host", () => {
	const guard = settingByName("refGuard")!;
	for (const host of HOSTS) {
		const block = readSetting(guard, host, { variable: name => name === "KATA_REF_GUARD" ? " Block " : undefined });
		expect({ host, ...block }).toEqual({ host, value: true, source: "env:KATA_REF_GUARD", warnings: [] });
		const bad = readSetting(guard, host, { variable: name => name === "KATA_REF_GUARD" ? "disable" : undefined });
		expect({ host, warnings: bad.warnings }).toEqual({ host, warnings: ['KATA_REF_GUARD="disable" is not on/off; treated as on'] });
		expect(bad.value).toBe(true);
	}
	for (const [host, drive] of [["claude", (v: string) => claude({}, new Map([["KATA_REF_GUARD", v]]))], ["opencode", (v: string) => opencode({}, { KATA_REF_GUARD: v })], ["dsh", (v: string) => dsh({}, { KATA_REF_GUARD: v })]] as const) {
		expect(drive("block").warnings, host).toEqual([]);
		expect(drive("disable").warnings, host).toEqual(['KATA_REF_GUARD="disable" is not on/off; treated as on']);
	}
	expect(omp({}, { KATA_REF_GUARD: "disable" }).report().warnings).toEqual(['KATA_REF_GUARD="disable" is not on/off; treated as on']);
	expect(piSetting("refGuard", { KATA_REF_GUARD: "disable" }).warnings).toHaveLength(1);
});

test("another host's variable is named when this host's own sources are unset, and only then", () => {
	const report = (options: Record<string, unknown>, env: Record<string, string>) => omp(options, env).report().warnings;
	expect(report({}, { KATA_PI_LIVE_INBOX: "off" })).toEqual(["KATA_PI_LIVE_INBOX is set, but this is omp: liveInbox reads KATA_OMP_LIVE_INBOX"]);
	expect(report({}, { KATA_PI_LIVE_INBOX: "off", KATA_OMP_LIVE_INBOX: "on" })).toEqual([]);
	expect(report({ liveInbox: true }, { KATA_PI_LIVE_INBOX: "off" })).toEqual([]);
	// pi loads omp's executable and debug variables on purpose.
	expect(settingsReport("pi", { variable: name => name === "KATA_OMP_EXECUTABLE" ? "/x" : undefined }).warnings).toEqual([]);
	expect(dsh({}, { KATA_OMP_LIVE_INBOX: "off" }).warnings).toEqual(["KATA_OMP_LIVE_INBOX is set, but this is dsh: liveInbox reads KATA_DSH_LIVE_INBOX"]);
});

test("a default-valued option that loses to a variable is not worth a warning", () => {
	expect(claude({ liveInbox: true }, new Map([["KATA_CLAUDE_LIVE_INBOX", "off"]])).warnings).toEqual([]);
	expect(opencode({ refGuard: true }, { KATA_REF_GUARD: "off" }).warnings).toEqual([]);
});

// The registry's integrity.
const root = path.resolve(import.meta.dir, "../..");
const adapterFiles = (): string[] => {
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (["core", "node_modules", "tests", "types", "assets"].includes(entry.name)) continue;
			const file = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(file);
			else if (/\.tsx?$/.test(entry.name) && !readFileSync(file, "utf8").startsWith("// Generated from core/")) found.push(file);
		}
	};
	walk(path.join(root, "plugins"));
	return found;
};

test("every KATA_ variable an adapter names is a registry variable, a core variable or an internal one", () => {
	const known = new Set<string>([...CORE_ENV, ...TRANSCRIPT_ENV, ...INTERNAL_ENV, "KATA_SERVER", "KATA_DSN", ...SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : []))]);
	const unknown: string[] = [];
	const files = adapterFiles();
	expect(files.length).toBeGreaterThan(20);
	for (const file of files) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(/"(KATA_[A-Z_]+)"|\benv\.(KATA_[A-Z_]+)/g)) {
			const name = match[1] ?? match[2]!;
			if (!known.has(name)) unknown.push(`${path.relative(root, file)}: ${name}`);
		}
	}
	expect(unknown).toEqual([]);
});

test("Claude's options are the manifest's userConfig keys and omp's the package's stored settings", () => {
	const options = (host: HostId) => settingsOf(host).flatMap(setting => setting.hosts[host]?.option ?? []).sort();
	const manifest = JSON.parse(readFileSync(path.join(root, "plugins/claude-code/.claude-plugin/plugin.json"), "utf8"));
	expect(options("claude")).toEqual(Object.keys(manifest.userConfig).sort());
	const omp = JSON.parse(readFileSync(path.join(root, "plugins/oh-my-pi/package.json"), "utf8"));
	expect(options("omp")).toEqual(Object.keys(omp.omp.settings).sort());
});

test("the registry is consistent: shared variables are core variables, and every departure from the common rule says why", () => {
	const names = SETTINGS.map(setting => setting.name);
	expect(new Set(names).size).toBe(names.length);
	for (const setting of SETTINGS) {
		if (setting.scope === "shared") expect(CORE_ENV as readonly string[], setting.name).toContain(setting.env!);
		for (const host of Object.keys(setting.hosts) as HostId[]) {
			const entry = setting.hosts[host]!;
			expect(varsOf(setting, host).length > 0 || entry.option !== undefined, `${setting.name} on ${host} has no source`).toBe(true);
			const departs = (entry.order ?? "option") !== "option" || entry.default !== undefined || (entry.vars?.length ?? 0) > 1 || /debugFile/.test(setting.name) && host === "claude";
			if (departs) expect(entry.reason, `${setting.name} on ${host}`).toBeTruthy();
			if (entry.order) expect(entry.option !== undefined && varsOf(setting, host).length > 0, `${setting.name} on ${host} orders one source`).toBe(true);
		}
	}
});

test("two variables of one host are a fallback chain: pi's own and omp's executable never warn about each other, an option against a variable does", () => {
	expect(piSetting("executable", { KATA_PI_EXECUTABLE: "/a", KATA_OMP_EXECUTABLE: "/b" })).toMatchObject({ value: "/a", warnings: [] });
	expect(settingsReport("pi", { variable: name => ({ KATA_PI_DEBUG: "/a", KATA_OMP_DEBUG: "/b" })[name] }).warnings).toEqual([]);
	expect(claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", "/b"]])).warnings).toHaveLength(1);
});

test("a conflict warning shows the losing value escaped and capped, like an unreadable one", () => {
	const long = "x".repeat(80);
	const [warning] = claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", `/b\n${long}`]])).warnings;
	expect(warning).not.toContain("\n");
	expect(warning!.length).toBeLessThan(120);
	expect(warning).toContain('KATA_CLAUDE_EXECUTABLE="/b\\n');
});

test("Codex's KATA_CODEX_DELEGATES reads 0, false and no as off, like off", async () => {
	const { trackFreeSpawns } = await import("../../plugins/codex/src/codex-runtime");
	const before = process.env.KATA_CODEX_DELEGATES;
	try {
		for (const [value, tracked] of [["off", false], ["0", false], ["false", false], [" No ", false], ["on", true], ["1", true], ["bogus", true], ["", true]] as const) {
			process.env.KATA_CODEX_DELEGATES = value;
			expect(trackFreeSpawns(), value).toBe(tracked);
		}
		delete process.env.KATA_CODEX_DELEGATES;
		expect(trackFreeSpawns()).toBe(true);
	} finally { if (before === undefined) delete process.env.KATA_CODEX_DELEGATES; else process.env.KATA_CODEX_DELEGATES = before; }
});

test("Claude Code's readEnv asks for every variable the registry gives Claude, and EXECUTABLE_VARS is the registry's", async () => {
	const { readEnv, EXECUTABLE_VARS } = await import("../../plugins/claude-code/src/settings");
	const asked: string[] = [];
	await readEnv({ env: { get: async (name: string) => { asked.push(name); return undefined; } } } as never);
	const wanted = SETTINGS.flatMap(setting => setting.hosts.claude ? varsOf(setting, "claude") : []);
	expect(wanted.length).toBeGreaterThan(8);
	for (const name of wanted) expect(asked, name).toContain(name);
	expect([...EXECUTABLE_VARS]).toEqual([...settingByName("executable")!.hosts.claude!.vars!]);
});

test("dsh reads its tool names through the registry, trimmed", () => {
	expect(dsh({ todoTool: " my_todo ", subagentTool: "  " }, {})).toMatchObject({ todoTool: "my_todo", subagentTool: "subagent" });
	expect(dsh(undefined, {})).toMatchObject({ todoTool: "todo_write", subagentTool: "subagent" });
});
