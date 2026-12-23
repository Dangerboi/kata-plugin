import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CORE_ENV, KATA_STORE_ENV, TRANSCRIPT_ENV } from "../../core/platform";
import { HOSTS, INTERNAL_ENV, inboxPollMs, SETTINGS, defaultOf, hostSettings, readSetting, settingByName, settingsOf, settingsReport, varsOf, type HostId, type HostSettings } from "../../core/settings";
import { resolveSettings as claude } from "../../plugins/claude-code/src/settings";
import { resolveSettings as ompResolve } from "../../plugins/oh-my-pi/src/settings";
const omp = (options: Record<string, unknown>, vars: Record<string, string | undefined>) => ompResolve(() => options, vars);
import { settingsOver } from "../support/core-settings";

type Vars = Record<string, string | undefined>;
const opencode = (options: Record<string, unknown> | undefined, vars: Vars) => settingsOver("opencode", options, vars);
const dsh = (options: Record<string, unknown> | undefined, vars: Vars) => settingsOver("dsh", options, vars);

const read = (name: string, host: HostId, options: Record<string, unknown> | undefined, vars: Vars = {}) => readSetting(settingByName(name)!, host, { options, variable: key => vars[key] });

// `readSetting`, once, against literal cases: the reading rule is written in the registry and checked here, not restated per host.
test("a text setting: an option beats a variable, text is trimmed, a blank or unreadable source is skipped", () => {
	expect(read("executable", "opencode", { executable: "/a" }, { KATA_OPENCODE_EXECUTABLE: "/b" })).toMatchObject({ value: "/a", source: "option" });
	expect(read("executable", "opencode", undefined, { KATA_OPENCODE_EXECUTABLE: " /b " })).toMatchObject({ value: "/b", source: "env:KATA_OPENCODE_EXECUTABLE" });
	expect(read("executable", "opencode", { executable: "  " }, { KATA_OPENCODE_EXECUTABLE: "/b" })).toMatchObject({ value: "/b", source: "env:KATA_OPENCODE_EXECUTABLE" });
	expect(read("executable", "opencode", { executable: "" }, { KATA_OPENCODE_EXECUTABLE: "  " })).toMatchObject({ value: "kata", source: "default", warnings: [] });
	expect(read("executable", "opencode", { executable: 5 }, {})).toMatchObject({ value: "kata", source: "default", warnings: ["executable must be text, not 5; it is ignored"] });
	expect(read("executable", "opencode", { executable: ["x"] }, { KATA_OPENCODE_EXECUTABLE: "/b" })).toMatchObject({ value: "/b", warnings: ['executable must be text, not ["x"]; it is ignored'] });
});

test("a switch reads on and off in any case and padding, skips a blank source, and treats anything else as unreadable with its default", () => {
	for (const word of ["1", "true", "on", "yes", " ON ", "Yes"]) expect(read("liveInbox", "pi", undefined, { KATA_PI_LIVE_INBOX: word }), word).toMatchObject({ value: true, source: "env:KATA_PI_LIVE_INBOX", warnings: [] });
	for (const word of ["0", "false", "off", "no", " OFF ", "No"]) expect(read("liveInbox", "pi", undefined, { KATA_PI_LIVE_INBOX: word }), word).toMatchObject({ value: false, source: "env:KATA_PI_LIVE_INBOX", warnings: [] });
	expect(read("liveInbox", "pi", undefined, { KATA_PI_LIVE_INBOX: "  " })).toMatchObject({ value: true, source: "default", warnings: [] });
	expect(read("liveInbox", "pi", undefined, { KATA_PI_LIVE_INBOX: "disable" })).toMatchObject({ value: true, source: "default", warnings: ['KATA_PI_LIVE_INBOX="disable" is not on/off; treated as on'] });
	expect(read("liveInbox", "dsh", { liveInbox: 5 }, {})).toMatchObject({ value: true, warnings: ["liveInbox option 5 is not on/off; treated as on"] });
	expect(read("liveInbox", "dsh", { liveInbox: false }, {})).toMatchObject({ value: false, source: "option" });
});

test("a switch's own on-words and defaults: refGuard reads block as on, and a host's default may differ from the registry's", () => {
	expect(read("refGuard", "pi", undefined, { KATA_REF_GUARD: " Block " })).toMatchObject({ value: true, warnings: [] });
	expect(read("contract", "claude", undefined)).toMatchObject({ value: false, source: "default" });
	expect(read("contract", "dsh", undefined)).toMatchObject({ value: true, source: "default" });
});

test("either-off: either source turning a switch off wins, whichever it is", () => {
	const guard = (option: unknown, variable?: string) => read("refGuard", "claude", { refGuard: option }, { KATA_REF_GUARD: variable });
	expect(guard(true, "off").value).toBe(false);
	expect(guard(false, "on").value).toBe(false);
	expect(guard(true, "on").value).toBe(true);
	expect(guard(undefined, "off").value).toBe(false);
});

test("variable order: a variable beats the stored option, a blank one included for text", () => {
	expect(read("liveInbox", "omp", { liveInbox: true }, { KATA_OMP_LIVE_INBOX: "0" })).toMatchObject({ value: false, source: "env:KATA_OMP_LIVE_INBOX" });
	expect(read("defaultProject", "omp", { defaultProject: "stored" }, { KATA_DEFAULT_PROJECT: "" })).toMatchObject({ value: "", source: "env:KATA_DEFAULT_PROJECT" });
	expect(read("defaultProject", "omp", { defaultProject: "stored" }, {})).toMatchObject({ value: "stored", source: "option" });
});

// Each host's resolver hands the registry its host id, its option keys and its variables: set one source of every setting it
// reads, and the resolver says that source decided.
const RESOLVERS: Record<string, (options: Record<string, unknown> | undefined, vars: Vars) => HostSettings> = {
	claude: (options, vars) => claude(options, new Map(Object.entries(vars).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]))),
	omp: (options, vars) => omp(options ?? {}, vars),
	opencode: (options, vars) => settingsOver("opencode", options, vars),
	dsh: (options, vars) => settingsOver("dsh", options, vars),
	hermes: (options, vars) => settingsOver("hermes", options, vars),
};
const probe = (setting: ReturnType<typeof settingsOf>[number], host: HostId) => setting.kind === "switch" ? !defaultOf(setting, host) : "probe";
for (const [host, resolve] of Object.entries(RESOLVERS) as [HostId, (typeof RESOLVERS)[string]][]) {
	test(`${host}: the resolver reads every registry setting from the host's own option key and variables`, () => {
		let checked = 0;
		for (const setting of settingsOf(host)) {
			const { option } = setting.hosts[host]!;
			const word = (value: boolean | string) => typeof value === "boolean" ? (value ? "on" : "off") : value;
			const want = probe(setting, host);
			expect(resolve(undefined, {}).host).toBe(host);
			for (const name of varsOf(setting, host)) {
				const settings = resolve(undefined, { [name]: word(want) });
				expect(settings.value(setting.name), `${setting.name} from ${name}`).toBe(want);
				expect(settings.report().sources[setting.name], `${setting.name} from ${name}`).toBe(`env:${name}`);
				checked++;
			}
			if (option) {
				const settings = resolve({ [option]: want }, {});
				expect(settings.value(setting.name), `${setting.name} from ${option}`).toBe(want);
				expect(settings.report().sources[setting.name], `${setting.name} from ${option}`).toBe("option");
				checked++;
			}
		}
		expect(checked).toBeGreaterThan(10);
	});

	test(`${host}: an option the host does not read is a warning, with the nearest real one named when only the case differs`, () => {
		const first = settingsOf(host).flatMap(setting => setting.hosts[host]?.option ?? [])[0]!;
		expect(resolve({ nonsense: 1 }, {}).report().warnings).toEqual(["nonsense is not an option"]);
		expect(resolve({ [first.toUpperCase()]: "x" }, {}).report().warnings[0]).toBe(`${first.toUpperCase()} is not an option; did you mean ${first}?`);
		expect(resolve({ [first]: undefined }, {}).report().warnings).toEqual([]);
	});
}

test("a host with no options (pi, Codex, Antigravity) has none to warn about", () => {
	for (const host of ["pi", "codex", "antigravity"] as const) expect(hostSettings(host, { variable: () => undefined }).report().warnings).toEqual([]);
});

test("the core's env lookup answers a setting the host keeps an option for, and leaves the rest to the host's environment", () => {
	const settings = opencode({ refGuard: "off", teammate: " lead " }, { KATA_REF_GUARD: "on", KATA_INBOX_USER: "a/b" });
	expect(settings.env("KATA_REF_GUARD")).toBe("off");
	expect(settings.env("KATA_TEAMMATE")).toBe("lead");
	expect(settings.env("KATA_INBOX_USER")).toBeUndefined();
	expect(settings.kataEnv).toEqual({ KATA_TEAMMATE: "lead" });
	expect(hostSettings("pi", { variable: name => name === "KATA_REF_GUARD" ? "off" : undefined }).env("KATA_REF_GUARD")).toBeUndefined();
});

test("every host reads its executable and debug file through the registry, Codex and Antigravity included", () => {
	for (const host of HOSTS) {
		const vars = settingByName("executable")!.hosts[host]!.vars!, debug = settingByName("debugFile")!.hosts[host]!.vars!;
		expect(vars.length, host).toBeGreaterThan(0);
		expect(debug.length, host).toBeGreaterThan(0);
		const settings = hostSettings(host, { variable: name => name === vars[0] ? " /bin/kata " : name === debug[0] ? "/tmp/debug.log" : undefined });
		expect(settings.executable, host).toBe("/bin/kata");
		expect(settings.debugFile, host).toBe("/tmp/debug.log");
		expect(hostSettings(host, { variable: () => undefined }).executable, host).toBe("kata");
		expect(hostSettings(host, { variable: () => undefined }).debugFile, host).toBeUndefined();
	}
});

test("Codex reads its delegates switch and the inbox poll through the core's registry and reader", async () => {
	const { settings, trackFreeSpawns } = await import("../../plugins/codex/src/codex-runtime");
	const inboxIntervalMs = () => inboxPollMs(process.env.KATA_INBOX_POLL_SECONDS);
	const names = ["KATA_CODEX_DELEGATES", "KATA_INBOX_POLL_SECONDS", "KATA_CODEX_EXECUTABLE", "KATA_CODEX_DEBUG"];
	const before = names.map(name => process.env[name]);
	try {
		for (const name of names) delete process.env[name];
		expect(trackFreeSpawns()).toBe(true);
		expect(inboxIntervalMs()).toBe(15_000);
		process.env.KATA_CODEX_DELEGATES = " No ";
		process.env.KATA_INBOX_POLL_SECONDS = "2";
		process.env.KATA_CODEX_EXECUTABLE = "/opt/kata";
		process.env.KATA_CODEX_DEBUG = "/tmp/codex.log";
		expect(trackFreeSpawns()).toBe(false);
		expect(inboxIntervalMs()).toBe(2_000);
		expect(settings.executable).toBe("/opt/kata");
		expect(settings.debugFile).toBe("/tmp/codex.log");
		process.env.KATA_CODEX_DELEGATES = "bogus";
		expect(trackFreeSpawns()).toBe(true);
		expect(settings.report().warnings).toEqual(['KATA_CODEX_DELEGATES="bogus" is not on/off; treated as on']);
	} finally { names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }); }
});

test("omp's KATA_OMP_LIVE_INBOX=0 beats a stored liveInbox: true, and the status says which won", () => {
	const settings = omp({ liveInbox: true }, { KATA_OMP_LIVE_INBOX: "0" });
	expect(settings.on("liveInbox")).toBe(false);
	expect(settings.report()).toEqual({ sources: { liveInbox: "env:KATA_OMP_LIVE_INBOX" }, warnings: [] });
	const reversed = omp({ liveInbox: false }, { KATA_OMP_LIVE_INBOX: "1" });
	expect(reversed.on("liveInbox")).toBe(true);
	expect(reversed.report().warnings).toEqual(['KATA_OMP_LIVE_INBOX="1" wins over the liveInbox option']);
});

test("a stored option beats a variable on Claude Code, and says so when they differ", () => {
	const settings = claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", "/b"]]));
	expect(settings.executable).toBe("/a");
	expect(settings.report().warnings).toEqual(['kataExecutable option wins over KATA_CLAUDE_EXECUTABLE="/b"']);
	expect(settings.report().sources.executable).toBe("option");
});

test("Claude Code's contract defaults to off, dsh's to on, and a contractSource under an off contract warns", () => {
	expect(claude({}, new Map()).on("contract")).toBe(false);
	expect(claude({ contract: true }, new Map()).on("contract")).toBe(true);
	expect(dsh({}, {}).on("contract")).toBe(true);
	expect(claude({ contractSource: "a.md" }, new Map()).report().warnings).toEqual(["the contractSource option is set but the contract option is off; nothing reads it"]);
	expect(claude({}, new Map([["KATA_CONTRACT_SOURCE", "b.md"]])).report().warnings).toEqual([]);
	expect(claude({ contractSource: "a.md", contract: true }, new Map()).report().warnings).toEqual([]);
});

test("KATA_REF_GUARD=\"disable\" gives one warning on every host, and KATA_REF_GUARD=block none", () => {
	const guard = settingByName("refGuard")!;
	for (const host of HOSTS) {
		const bad = readSetting(guard, host, { variable: name => name === "KATA_REF_GUARD" ? "disable" : undefined });
		expect({ host, warnings: bad.warnings }).toEqual({ host, warnings: ['KATA_REF_GUARD="disable" is not on/off; treated as on'] });
		expect(bad.value).toBe(true);
	}
	for (const [host, drive] of [["claude", (v: string) => claude({}, new Map([["KATA_REF_GUARD", v]]))], ["opencode", (v: string) => opencode({}, { KATA_REF_GUARD: v })], ["dsh", (v: string) => dsh({}, { KATA_REF_GUARD: v })]] as const) {
		expect(drive("block").report().warnings, host).toEqual([]);
		expect(drive("disable").report().warnings, host).toEqual(['KATA_REF_GUARD="disable" is not on/off; treated as on']);
	}
	expect(omp({}, { KATA_REF_GUARD: "disable" }).report().warnings).toEqual(['KATA_REF_GUARD="disable" is not on/off; treated as on']);
	expect(hostSettings("pi", { variable: name => name === "KATA_REF_GUARD" ? "disable" : undefined }).report().warnings).toHaveLength(1);
});

test("another host's variable is named when this host's own sources are unset, and only then", () => {
	const report = (options: Record<string, unknown>, env: Record<string, string>) => omp(options, env).report().warnings;
	expect(report({}, { KATA_PI_LIVE_INBOX: "off" })).toEqual(["KATA_PI_LIVE_INBOX is set, but this is omp: liveInbox reads KATA_OMP_LIVE_INBOX"]);
	expect(report({}, { KATA_PI_LIVE_INBOX: "off", KATA_OMP_LIVE_INBOX: "on" })).toEqual([]);
	expect(report({ liveInbox: true }, { KATA_PI_LIVE_INBOX: "off" })).toEqual([]);
	// pi loads omp's executable and debug variables on purpose.
	expect(settingsReport("pi", { variable: name => name === "KATA_OMP_EXECUTABLE" ? "/x" : undefined }).warnings).toEqual([]);
	expect(dsh({}, { KATA_OMP_LIVE_INBOX: "off" }).report().warnings).toEqual(["KATA_OMP_LIVE_INBOX is set, but this is dsh: liveInbox reads KATA_DSH_LIVE_INBOX"]);
});

test("a default-valued option that loses to a variable is not worth a warning", () => {
	expect(claude({ liveInbox: true }, new Map([["KATA_CLAUDE_LIVE_INBOX", "off"]])).report().warnings).toEqual([]);
	expect(opencode({ refGuard: true }, { KATA_REF_GUARD: "off" }).report().warnings).toEqual([]);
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
	const known = new Set<string>([...CORE_ENV, ...TRANSCRIPT_ENV, ...INTERNAL_ENV, ...KATA_STORE_ENV, ...SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : []))]);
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
	expect(read("executable", "pi", undefined, { KATA_PI_EXECUTABLE: "/a", KATA_OMP_EXECUTABLE: "/b" })).toMatchObject({ value: "/a", warnings: [] });
	expect(settingsReport("pi", { variable: name => ({ KATA_PI_DEBUG: "/a", KATA_OMP_DEBUG: "/b" })[name] }).warnings).toEqual([]);
	expect(claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", "/b"]])).report().warnings).toHaveLength(1);
});

test("a conflict warning shows the losing value escaped and capped, like an unreadable one", () => {
	const long = "x".repeat(80);
	const [warning] = claude({ kataExecutable: "/a" }, new Map([["KATA_CLAUDE_EXECUTABLE", `/b\n${long}`]])).report().warnings;
	expect(warning).not.toContain("\n");
	expect(warning!.length).toBeLessThan(120);
	expect(warning).toContain('KATA_CLAUDE_EXECUTABLE="/b\\n');
});

test("Claude Code's readEnv asks for every variable the registry gives Claude", async () => {
	const { readEnv } = await import("../../plugins/claude-code/src/settings");
	const asked: string[] = [];
	await readEnv({ env: { get: async (name: string) => { asked.push(name); return undefined; } } } as never);
	const wanted = SETTINGS.flatMap(setting => setting.hosts.claude ? varsOf(setting, "claude") : []);
	expect(wanted.length).toBeGreaterThan(8);
	for (const name of wanted) expect(asked, name).toContain(name);
});

test("a leading ~/ of every path setting is the home folder, from any source on any host; other values are left as written", () => {
	const paths = SETTINGS.filter(setting => setting.path);
	expect(paths.map(setting => setting.name).sort()).toEqual(["contractSource", "debugFile", "executable", "node"]);
	for (const setting of paths) for (const host of Object.keys(setting.hosts) as HostId[]) {
		const option = setting.hosts[host]!.option;
		for (const name of varsOf(setting, host)) expect(read(setting.name, host, undefined, { [name]: "~/x/y", HOME: "/home/u" }).value, `${setting.name} ${host} ${name}`).toBe("/home/u/x/y");
		if (option) expect(read(setting.name, host, { [option]: "~/x/y" }, { HOME: "/home/u" }).value, `${setting.name} ${host} option`).toBe("/home/u/x/y");
	}
	expect(read("executable", "claude", { kataExecutable: "~/bin/kata" }, { USERPROFILE: "/users/u" }).value).toBe("/users/u/bin/kata");
	for (const written of ["kata", "bin/~/kata", "~other/kata", "/opt/kata"]) expect(read("executable", "pi", undefined, { KATA_PI_EXECUTABLE: written, HOME: "/home/u" }).value).toBe(written);
	expect(read("teammate", "pi", undefined, { KATA_TEAMMATE: "~/x", HOME: "/home/u" }).value).toBe("~/x");
});

test("a teammate name Kata refuses and a poll interval that is no number are warned about by variable", () => {
	const warnings = (vars: Vars) => settingsReport("pi", { variable: name => vars[name] }).warnings.join("\n");
	expect(warnings({ KATA_TEAMMATE: "a b" })).toContain('KATA_TEAMMATE="a b" is not a teammate name');
	expect(warnings({ KATA_INBOX_POLL_SECONDS: "soon" })).toContain('KATA_INBOX_POLL_SECONDS="soon" is not a number of seconds');
	expect(warnings({ KATA_TEAMMATE: "a.b-1", KATA_INBOX_POLL_SECONDS: "0" })).toBe("");
});
