import { expect, setSystemTime, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { finishes, unique, until, poll } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { dshHost, savedLeads, type DshHost } from "./dsh-host";
import { quote } from "../../core/shell-lex";
import { MAIN_ONLY } from "../../core/session-status";
import * as dsh from "../../plugins/dsh/src/kata";
import type { DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import { LIMITS } from "../../plugins/dsh/core/limits";
import { dshFixture, PROJECT, AUTHOR, todos } from "./dsh-fixture";

// A lead that ends, resumes or survives a plugin reload, and what its storage keeps.
const { store, cwd, show, kata, commentsOf, binary, qref, kataBehind, kataCalls, wrapper, stderr, hosts, startLead, finish, planOf, close } = dshFixture();

test("a resumed session restores its plan and restarts attention", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume attention")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ ref, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Survive a restart", "pending"]));
	await finish(host);
	kataBehind.forgetCalls();
	const again = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a restart", "in_progress"]))).denied).toBeUndefined();
	expect(((await show(ref)).children ?? []).map((c: any) => c.metadata?.["todo.status"])).toEqual(["in_progress"]);
	expect(await until(() => kataCalls().some(call => call.includes(`attention-native pi start --session ${id}`)))).toBe(true);
});

test("a stored record the plugin cannot read is skipped and counted, and the readable ones still resume", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume beside a bad record")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ ref, liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Survive a bad neighbour", "pending"]));
	await finish(host);
	savedLeads(storage).set("garbage", { directory: 7 });
	stderr.length = 0;
	const again = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	expect(stderr.filter(line => line.includes("could not be read"))).toEqual([expect.stringContaining("1 saved session")]);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Survive a bad neighbour", "in_progress"]))).denied).toBeUndefined();
});

test("a disposed session's end finishes before the plugin's teardown closes the store, and the session resumes its plan", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({}, storage);
	await host.callTool(id, "todo_write", todos(["Left open", "pending"]));
	host.dispose(id);
	await finish(host);
	const again = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(id, "resume");
	expect((await again.callTool(id, "todo_write", todos(["Left open", "in_progress"]))).denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => [child.title, child.metadata?.["todo.status"]])).toEqual([["Left open", "in_progress"]]);
});

// Sessions dsh stored when it exited, made by running them: `resumable` leads with an open item (ended, nothing owed) and `owing` leads
// whose subagent still held its item when the lead ended with Kata out of reach (the hand-back is owed to the next start).
async function leftBehind(count: { resumable?: number; owing?: number }) {
	const storage = new Map<string, Map<string, unknown>>();
	const children = new Map<string, string>();
	const ended = async (n: number, work: (host: DshHost, id: string) => Promise<void>, behind = wrapper) => {
		const host = dshHost({ cwd, config: { executable: behind, contract: false, liveInbox: false }, storage });
		hosts.push(host);
		await host.start(dsh);
		const ids = Array.from({ length: n }, () => `session-${unique()}`);
		await Promise.all(ids.map(async id => { await host.createLead(id); await work(host, id); }));
		// The sweep reads leads in storage order, the order of each lead's first save; setting up in parallel makes that the order Kata
		// answered in, so the lists returned follow it (callers index them).
		const order = [...storage.get("kata_dsh/leads")!.keys()];
		const place = (id: string) => { const at = order.indexOf(id); if (at < 0) throw new Error(`lead ${id} was never saved`); return at; };
		ids.sort((a, b) => place(a) - place(b));
		return { host, ids };
	};
	const resumable = await ended(count.resumable ?? 0, async (host, id) => { await host.callTool(id, "todo_write", todos(["Still open", "pending"])); });
	for (const id of resumable.ids) resumable.host.dispose(id);
	await finish(resumable.host);
	const down = kataWrapper(store.scratch, { target: binary, name: `dsh-owing-${unique()}` });
	const owing = await ended(count.owing ?? 0, async (host, id) => {
		await host.callTool(id, "todo_write", todos(["Held work", "pending"]));
		const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Held work".', description: "Held work", name: `worker${unique()}` });
		await host.step(childId!);
		children.set(id, childId!);
	}, down.path);
	const tasks = await Promise.all(owing.ids.map(async id => qref((await planOf(id)).children[0])));
	down.kataDown();
	for (const id of owing.ids) owing.host.dispose(id);
	await finish(owing.host);
	return { storage, resumable: resumable.ids, owing: owing.ids, tasks, children };
}

const statusOf = async (ref: string) => (await show(ref)).issue.status;

// Who works the item for a subagent: its owner while the subagent's mark is on it. A handed-back item stays the lead's.
const heldBy = async (ref: string): Promise<string | undefined> => { const { issue } = await show(ref); return issue.metadata?.["dsh.subagent_id"] ? issue.owner : undefined; };

const sweeping = async (storage: Map<string, Map<string, unknown>>, behind = wrapper, config: Record<string, unknown> = {}) => {
	const host = dshHost({ cwd, config: { executable: behind, contract: false, liveInbox: false, ...config }, storage });
	hosts.push(host);
	await host.start(dsh);
	await finish(host);
};

test("however old, startup removes only an ended record that no work keeps", async () => {
	const { storage, resumable: [open] } = await leftBehind({ resumable: 1 });
	const ended = async (config: Record<string, unknown>, work: (host: DshHost, id: string) => Promise<unknown>) => {
		const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false, ...config }, storage });
		hosts.push(host);
		await host.start(dsh);
		const id = `session-${unique()}`;
		await host.createLead(id);
		await work(host, id);
		host.dispose(id);
		await finish(host);
		return id;
	};
	const ref = `${PROJECT}#${await store.issue("Adopted parent")}`;
	await kata(["claim", ref, "--json"]);
	const adopted = await ended({ ref }, (host, id) => host.callTool(id, "todo_write", todos(["Under the ticket", "pending"])));
	const down = kataWrapper(store.scratch, { target: binary, name: `dsh-local-${unique()}` });
	down.kataDown();
	const local = await ended({ executable: down.path }, async (host, id) => { await host.callTool(id, "todo_write", todos(["Only here", "pending"])); });
	const address = `${AUTHOR}/dsh-expiry`;
	process.env.KATA_INBOX_USER = address;
	let told: string;
	try {
		await kata(["notify", await store.issue("Told before the end"), "--to", address, "--message", "dsh-expiry-ping", "--json"]);
		told = await ended({}, (host, id) => host.step(id));
	} finally { delete process.env.KATA_INBOX_USER; }
	const records = storage.get("kata_dsh/leads")!;
	setSystemTime(new Date(Date.now() + 31 * 86_400_000));
	try { await sweeping(storage); } finally { setSystemTime(); }
	expect([open, adopted, local, told].map(id => records.has(id))).toEqual([true, true, true, false]);
});

test("startup bounds the number of ended leads it retries", async () => {
	const { storage, tasks } = await leftBehind({ owing: 7 });
	expect(await Promise.all(tasks.map(heldBy))).toEqual(tasks.map(() => AUTHOR));
	await sweeping(storage);
	expect((await Promise.all(tasks.map(heldBy))).filter(owner => owner === undefined)).toHaveLength(5);
});

test("startup finishes the hand-backs owed beyond resumable-only leads", async () => {
	const { storage, tasks } = await leftBehind({ resumable: 5, owing: 1 });
	await sweeping(storage);
	expect(await heldBy(tasks[0])).toBeUndefined();
});

test("storage records are not changed before a failed put", async () => {
	const id = `lead-${unique()}`;
	const borrowed = { directory: store.cwd, entries: [], accepted: {} };
	const before = structuredClone(borrowed);
	const host = dshHost({ cwd: store.cwd, config: { executable: store.binary, liveInbox: false } });
	const open = host.ctx.storageDomain.open;
	host.ctx.storageDomain.open = async (spec: DomainSpec) => {
		const domain = await open(spec);
		const table = domain.table("leads");
		return { ...domain, table: () => ({ ...table, get: () => borrowed, put: async () => { throw new Error("write failed"); } }) };
	};
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Borrowed record", "pending"]));
	expect(borrowed).toEqual(before);
});

// The whole life of a lead and one subagent, against a Kata that is not there or never answers: nothing the plugin does may leave a
// rejection unhandled (the afterEach in dsh-fixture.ts fails the test when the process reports one).
async function lifecycle(host: DshHost, id: string, resumed: string): Promise<void> {
	await host.createLead(resumed, "resume");
	await host.step(id);
	await host.callTool(id, "todo_write", todos(["Walk the lifecycle", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Walk the lifecycle".', description: "Walk the lifecycle", name: "walker" });
	if (childId) await host.step(childId);
	await host.callTool(id, "bash", { command: "kata list", description: "list" });
	await host.runCommand(id, "kata", "status");
	await host.turnStopping(id);
	if (childId) await host.endSubagent(id, childId, "completed", "Done.");
	host.dispose(id);
	host.dispose(resumed);
	await finish(host);
}

test("the whole lifecycle leaks no rejection when the Kata executable is missing", async () => {
	const { storage, resumable } = await leftBehind({ resumable: 1, owing: 1 });
	const host = dshHost({ cwd, config: { executable: path.join(store.scratch, "no-such-kata"), liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	const id = `lead-${unique()}`;
	await host.createLead(id);
	await lifecycle(host, id, resumable[0]);
});

// Every wait the plugin has on Kata, cut short, so a Kata that never answers costs a test the waits' count, not their length.
async function withShortWaits(body: () => Promise<void>) {
	const limits = LIMITS as unknown as Record<string, number>, saved = { ...limits };
	for (const [key, value] of Object.entries(saved)) if (key.endsWith("Ms") && value > 300) limits[key] = 300;
	try { await body(); } finally { Object.assign(limits, saved); }
}

test("the whole lifecycle leaks no rejection when Kata answers only after its timeout", async () => {
	const { storage, resumable } = await leftBehind({ resumable: 1, owing: 1 });
	const hanging = path.join(store.scratch, "dsh-slow-kata.sh");
	writeFileSync(hanging, `#!/bin/bash\nexec sleep 20\n`);
	chmodSync(hanging, 0o755);
	await withShortWaits(async () => {
		const host = dshHost({ cwd, config: { executable: hanging, liveInbox: false }, storage });
		hosts.push(host);
		await host.start(dsh);
		// The lead's start returns within its waits for the bind and the contract however long Kata takes.
		const id = `lead-${unique()}`;
		expect(await finishes(host.createLead(id), 3_000)).toBe(true);
		await lifecycle(host, id, resumable[0]);
	});
}, 60_000);

// The lead store with controls: saves of the session `only` (all, when unset) fail while `failing` is set, and wait for `gate` while it is set.
function controlStore(host: DshHost, only?: string) {
	const control: { failing: boolean; failed: number; gate?: Promise<void> } = { failing: false, failed: 0 };
	const open = host.ctx.storageDomain.open;
	host.ctx.storageDomain.open = async (spec: DomainSpec) => {
		const domain = await open(spec);
		const table = domain.table("leads");
		return { ...domain, table: () => ({ ...table, put: async (key: string, value: unknown) => {
			if (only !== undefined && key !== only) return table.put(key, value);
			await control.gate;
			if (control.failing) { control.failed++; throw new Error("write failed"); }
			return table.put(key, value);
		} }) };
	};
	return control;
}

test("a lead whose end was cut short in the middle is finished by the next start", async () => {
	const held = kataWrapper(store.scratch, { target: binary, name: "dsh-end-held" });
	const { host, id } = await startLead({ executable: held.path, liveInbox: false, contract: false });
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "pending"]));
	const { parent, children } = await planOf(id);
	await close(qref(children[0]));
	await host.callTool(id, "todo_write", todos(["Closed before the kill", "completed"]));
	held.holdCalls("close");
	host.dispose(id);
	// The end is in the audit of the plan's parent: dsh's storage holds what the process leaves behind when it dies here.
	expect(await until(() => held.kataCalls().some(call => call.startsWith(`close ${qref(parent)}`)))).toBe(true);
	const died = new Map([...host.storage].map(([key, table]) => [key, new Map(structuredClone([...table]))]));
	held.releaseCalls();
	await finish(host);
	expect(await statusOf(qref(parent))).toBe("closed");
	await kata(["reopen", qref(parent), "--json"]);
	const next = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage: died });
	hosts.push(next);
	await next.start(dsh);
	await finish(next);
	expect(await statusOf(qref(parent))).toBe("closed");
});

test("records that keep failing do not hold back the ended sessions behind them", async () => {
	const { storage, tasks } = await leftBehind({ owing: 7 });
	// Kata refuses every hand-back in the first start: five sessions are tried and keep their records.
	const outage = kataWrapper(store.scratch, { target: binary, name: "dsh-outage-for" });
	outage.refuse("meta unset * dsh.subagent_id*");
	await sweeping(storage, outage.path);
	expect(await Promise.all(tasks.map(heldBy))).toEqual(tasks.map(() => AUTHOR));
	// The next start tries first the sessions it has not tried, so the last two are handed back whatever happens to the others.
	await sweeping(storage);
	const owners = await Promise.all(tasks.map(heldBy));
	expect(owners.slice(5)).toEqual([undefined, undefined]);
	expect(owners.filter(owner => owner === undefined)).toHaveLength(5);
}, 60_000);

test("a lead whose end could not save is gone, and a resume of its session starts a fresh one", async () => {
	const ref = `${PROJECT}#${await store.issue("End save failure")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	const control = controlStore(host);
	hosts.push(host);
	await host.start(dsh);
	const id = `session-${unique()}`;
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Survive a failed end save", "pending"]));
	const starts = () => kataCalls().filter(call => call.includes(`attention-native pi start --session ${id}`)).length;
	expect(await until(() => starts() === 1)).toBe(true);
	control.failing = true;
	host.dispose(id);
	// The end saves its mark and then its result; both fail.
	expect(await until(() => control.failed >= 2)).toBe(true);
	control.failing = false;
	await host.createLead(id, "resume");
	expect(await until(() => starts() === 2)).toBe(true);
});

test("a todo call that changed Kata is not refused because its list could not be saved", async () => {
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage: new Map() });
	const control = controlStore(host);
	hosts.push(host);
	await host.start(dsh);
	const id = `session-${unique()}`;
	await host.createLead(id);
	control.failing = true;
	const run = await host.callTool(id, "todo_write", todos(["Saved in Kata, not in dsh storage", "pending"]));
	expect(run.denied).toBeUndefined();
	expect((await planOf(id)).children.map((child: any) => child.title)).toEqual(["Saved in Kata, not in dsh storage"]);
});

test("a resume waits for the end of its own session and for no other", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	const first = `session-${unique()}`;
	const control = controlStore(host, first);
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(first);
	await host.callTool(first, "todo_write", todos(["Slow to end", "pending"]));
	let release!: () => void;
	control.gate = new Promise<void>(resolve => { release = resolve; });
	host.dispose(first);
	try { expect(await finishes(host.createLead(`session-${unique()}`, "resume"))).toBe(true); }
	finally { release(); }
});

test("a resume that waited while the plugin shut down builds no lead on the closed store", async () => {
	const ref = `${PROJECT}#${await store.issue("Resume during shutdown")}`;
	await kata(["claim", ref, "--json"]);
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: wrapper, ref, liveInbox: false }, storage });
	const id = `session-${unique()}`;
	const control = controlStore(host, id);
	hosts.push(host);
	await host.start(dsh);
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Resume across shutdown", "pending"]));
	const starts = () => kataCalls().filter(call => call.includes(`attention-native pi start --session ${id}`)).length;
	expect(await until(() => starts() === 1)).toBe(true);
	let release!: () => void;
	control.gate = new Promise<void>(resolve => { release = resolve; });
	host.dispose(id);
	const resumed = host.createLead(id, "resume");
	const listed = host.nextAgentsList();
	const shutdown = host.shutdown();
	// The teardown lists the agents once it has marked itself closed; the end it waits for is held until then.
	await listed;
	release();
	await Promise.all([resumed, shutdown]);
	expect(starts()).toBe(1);
});

test("a plugin that loads again under live sessions takes them up and does not end them", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Keep going across a reload", "pending"]));
	// The earlier instance goes. dsh keeps the session running and sends the new instance no `agent/created`.
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	const run = await second.callTool(first.id, "todo_write", todos(["Keep going across a reload", "in_progress"]));
	expect(run.denied).toBeUndefined();
	const { parent, children } = await planOf(first.id);
	expect(children.map((child: any) => child.metadata?.["todo.status"])).toEqual(["in_progress"]);
	// The sweep left the live session alone: its plan's parent is still open.
	expect(parent.status).toBe("open");
});

for (const [kind, origin] of [["a session that took another's place after a rewind", "rewind"], ["a fork of an older dsh that names its source", "none"]] as const) test(`${kind} is a lead, at its start, when the plugin loads again and when it is resumed`, async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	const rewound = `rewind-${unique()}`;
	await first.host.createFrom(rewound, first.id, origin);
	expect(first.host.system(rewound)).toContain("kata quickstart");
	await first.host.callTool(rewound, "todo_write", todos(["Planned after the rewind", "pending"]));
	expect((await planOf(rewound)).children.map((child: { title: string }) => child.title)).toEqual(["Planned after the rewind"]);
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(rewound, first.id, origin);
	await second.start(dsh);
	expect(await until(() => second.system(rewound).includes("kata quickstart"))).toBe(true);
	expect((await second.callTool(rewound, "todo_write", todos(["Planned after the rewind", "in_progress"]))).denied).toBeUndefined();
	expect((await planOf(rewound)).children.map((child: { metadata?: Record<string, unknown> }) => child.metadata?.["todo.status"])).toEqual(["in_progress"]);
	await finish(second);
	const third = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(third);
	await third.start(dsh);
	await third.createFrom(rewound, first.id, origin, "resume");
	expect((await third.step(rewound)).join("\n")).toContain("Planned after the rewind");
});

test("a side conversation is neither a lead nor a subagent, also when the plugin loads again under it", async () => {
	const { host, id } = await startLead({ liveInbox: false });
	const side = `side-${unique()}`;
	await host.createFrom(side, id, "side");
	expect(host.system(side)).toBe("");
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage: host.storage });
	await host.reload();
	hosts.push(second);
	second.live(id);
	second.live(side, id, "side");
	await second.start(dsh);
	expect(await until(() => second.system(id).includes("kata quickstart"))).toBe(true);
	expect(await second.runCommand(side, "kata", "status")).toEqual({ kind: "success", text: MAIN_ONLY });
	expect((await second.callTool(side, "bash", { command: "kata comment abcd --body x", description: "c" })).denied).toBeUndefined();
});

test("a plugin that loads again takes up the running subagents of a live lead", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Child runs across a reload", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Child runs across a reload".', description: "Child runs across a reload", name: "survivor" });
	await first.host.step(childId!);
	// It has acted, so the core would hand its issue back with a note if it took the child for gone.
	await first.host.callTool(childId!, "bash", { command: "echo working", description: "work" });
	// The earlier instance goes; dsh keeps both sessions running.
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(childId!, first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	// Its Kata commands still carry its teammate: the call is refused with the exact command, as before the reload.
	const command = `kata comment ${qref(task)} --body ${quote("progress")}`;
	// The child was registered when the plugin loaded; its Kata commands are refused until they carry its teammate.
	const refused = await poll(() => second.callTool(childId!, "bash", { command, description: "comment" }), run => run.denied !== undefined, 15_000);
	expect(refused.denied).toContain("Run Kata as your teammate, with this exact command instead:");
	// The reload raised no alarm on the live child: no "exited without closing" note, no needs-human flag.
	const quiet = await show(qref(task));
	expect((quiet.comments ?? []).map((comment: any) => comment.body).join("\n")).not.toMatch(/without closing/);
	expect(quiet.issue.metadata?.["work.attention"]).not.toBe("needs-human");
	// Its end is recorded: its report reaches the issue.
	await second.endSubagent(first.id, childId!, "completed", "SURVIVOR-REPORT");
	await second.turnStopping(first.id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("SURVIVOR-REPORT");
}, 60_000);

// A lead with one running subagent that has acted, on a plan item of its own.
async function startChild(title: string) {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos([title, "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: `Work "${title}".`, description: title, name: "worker" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	const load = async (children: string[] = [], prepare = (_next: DshHost) => {}) => {
		const next = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
		hosts.push(next);
		next.live(id);
		for (const child of children) next.live(child, id);
		prepare(next);
		await next.start(dsh);
		return next;
	};
	// dsh does not wait for the plugin to record an end, so it unloads the plugin while it still does.
	const endsAt = async (unload: "reload" | "shutdown", on: DshHost, report: string, unloading = async () => {}) => {
		const ended = on.endSubagent(id, childId!, "completed", report);
		await Promise.all([on[unload](), unloading()]);
		await ended;
		await load();
		expect(await poll(async () => (await commentsOf(qref(task))).join("\n"), text => text.includes(report), 15_000)).toContain(report);
	};
	return { storage, host, id, task, childId: childId!, load, endsAt };
}

test.each(["reload", "shutdown"] as const)("a subagent taken up at a reload keeps its report when it ends just before a %s", async unload => {
	const { host, childId, load, endsAt } = await startChild("Ends between two reloads");
	await host.reload();
	await endsAt(unload, await load([childId]), "TAKEN-UP-REPORT");
}, 60_000);

test.each(["reload", "shutdown"] as const)("a continued subagent keeps its report when it ends just before a %s, while its earlier exit is taken back", async unload => {
	const { storage, host, id, childId, endsAt } = await startChild("Continued before a reload");
	await host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	kataBehind.holdCalls();
	await host.continueChild(id, childId);
	await endsAt(unload, host, "FOLLOW-UP-REPORT", async () => {
		// A process that dies meanwhile leaves a record marked for the next start.
		const marked = await until(() => (savedLeads(storage).get(id) as { ending?: true } | undefined)?.ending === true);
		kataBehind.releaseCalls();
		expect(marked).toBe(true);
	});
}, 60_000);

// Kata is held while the lead continues the finished subagent, so the plugin goes with the first exit not yet taken back.
test.each(["unsettled", "commented", "settled"] as const)("a continued subagent that runs on across a reload keeps its reports, its first exit %s", async first => {
	const { host, id, childId, task, load } = await startChild("Runs on after a follow-up");
	const teammate = (await show(qref(task))).issue.metadata.teammate;
	if (first === "commented") await kata(["comment", qref(task), "--body", "OWN-COMMENT", "--teammate", teammate, "--json"]);
	if (first === "settled") { await host.endSubagent(id, childId, "completed", "FIRST-REPORT"); await host.turnStopping(id); }
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	const ahead = first === "settled"
		? host.callTool(id, "todo_write", todos(["Runs on after a follow-up", "in_progress"], ["Queued ahead", "pending"]))
		: host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	await host.continueChild(id, childId);
	const reloaded = host.reload();
	const left = await until(() => host.system(id) === "");
	kataBehind.releaseCalls();
	expect(left).toBe(true);
	await Promise.all([reloaded, ahead]);
	const next = await load([childId]);
	expect((await next.step(childId)).join("\n")).toContain("Your Kata issue is");
	await next.endSubagent(id, childId, "completed", "FOLLOW-UP-REPORT");
	const text = await poll(async () => (await commentsOf(qref(task))).join("\n"), all => all.includes("FOLLOW-UP-REPORT"), 15_000);
	// A subagent's own comment stands as its first run's report.
	expect(text.match(/OWN-COMMENT|FIRST-REPORT|FOLLOW-UP-REPORT/g)).toEqual([first === "commented" ? "OWN-COMMENT" : "FIRST-REPORT", "FOLLOW-UP-REPORT"]);
}, 60_000);

test("a first exit whose settle a reload cut off after its report posts that report once", async () => {
	const { host, id, childId, task, load } = await startChild("Cut off half way");
	kataBehind.slow(600);
	const ahead = host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	const reports = async () => (await commentsOf(qref(task))).join("\n").match(/FIRST-REPORT|FOLLOW-UP-REPORT/g);
	expect(await poll(reports, found => !!found, 15_000)).toEqual(["FIRST-REPORT"]);
	await host.continueChild(id, childId);
	await Promise.all([host.reload(), ahead]);
	kataBehind.slow(undefined);
	const next = await load([childId]);
	await next.endSubagent(id, childId, "completed", "FOLLOW-UP-REPORT");
	expect(await poll(reports, found => !!found?.includes("FOLLOW-UP-REPORT"), 15_000)).toEqual(["FIRST-REPORT", "FOLLOW-UP-REPORT"]);
}, 60_000);

test("a subagent continued while its first exit settles keeps its follow-up report", async () => {
	const { host, id, childId, task } = await startChild("Continued during the settle");
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	const first = host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	await host.continueChild(id, childId);
	const second = host.endSubagent(id, childId, "completed", "FOLLOW-UP-REPORT");
	kataBehind.releaseCalls();
	await Promise.all([first, second]);
	expect((await commentsOf(qref(task))).join("\n").match(/FIRST-REPORT|FOLLOW-UP-REPORT/g)).toEqual(["FIRST-REPORT", "FOLLOW-UP-REPORT"]);
}, 60_000);

test("a question a continued subagent asks while its first exit still settles stands", async () => {
	const { host, id, childId, task } = await startChild("Asks during the settle");
	const { teammate } = (await show(qref(task))).issue.metadata;
	const { denied } = await host.callTool(childId, "bash", { command: `kata meta set ${qref(task)} work.attention needs-human`, description: "ask" });
	const command = denied!.slice(denied!.lastIndexOf("\n") + 1);
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	const first = host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	await host.continueChild(id, childId);
	const asked = await host.callTool(childId, "bash", { command, description: "ask" });
	expect(asked.denied).toBeUndefined();
	await kata(["meta", "set", qref(task), "work.attention", "needs-human", "--json"]);
	kataBehind.releaseCalls();
	await first;
	await host.step(childId);
	await host.callTool(childId, "bash", { command: "echo on", description: "work" });
	await host.turnStopping(id);
	const { issue } = await show(qref(task));
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["work.attention"]).toBe("needs-human");
}, 60_000);

test("an end its instance could not record is recorded by the next one, once", async () => {
	const { host: first, id, childId, task, load } = await startChild("Take-back outlasts the wait");
	await first.endSubagent(id, childId, "completed", "FIRST-REPORT");
	await first.reload();
	// Another lead still saves its state, so the teardown has not ended the plugin's Kata calls yet.
	const other = `session-${unique()}`;
	let control!: ReturnType<typeof controlStore>;
	const host = await load([], next => { control = controlStore(next, other); });
	await host.createLead(other);
	await host.turnStopping(id);
	let release!: () => void;
	control.gate = new Promise<void>(resolve => { release = resolve; });
	let reloaded: Promise<void> | undefined;
	try {
		kataBehind.holdCalls();
		kataBehind.forgetCalls();
		await host.continueChild(id, childId);
		// The take-back is under way: its first Kata call is held.
		expect(await until(() => kataCalls().length > 0)).toBe(true);
		const ended = host.endSubagent(id, childId, "completed", "LATE-REPORT");
		reloaded = host.reload();
		// A lead the plugin let go of has no system-prompt text any more.
		const left = await until(() => host.system(id) === "");
		kataBehind.releaseCalls();
		expect(left).toBe(true);
		await ended;
		expect((await commentsOf(qref(task))).join("\n")).not.toContain("LATE-REPORT");
	} finally {
		release();
		await reloaded;
	}
	const reports = async () => (await commentsOf(qref(task))).join("\n").match(/FIRST-REPORT|LATE-REPORT/g);
	const next = await load();
	expect(await poll(reports, found => !!found?.includes("LATE-REPORT"), 15_000)).toEqual(["FIRST-REPORT", "LATE-REPORT"]);
	await next.reload();
	const last = await load();
	await last.turnStopping(id);
	expect(await reports()).toEqual(["FIRST-REPORT", "LATE-REPORT"]);
}, 60_000);

test("a subagent continued while its last end still waits keeps both runs' reports", async () => {
	const { host, id, childId, task } = await startChild("Continued while an end waits");
	await host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	await host.continueChild(id, childId);
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	const second = host.endSubagent(id, childId, "completed", "SECOND-REPORT");
	await host.continueChild(id, childId);
	const third = host.endSubagent(id, childId, "completed", "THIRD-REPORT");
	kataBehind.releaseCalls();
	await Promise.all([second, third]);
	expect((await commentsOf(qref(task))).join("\n").match(/FIRST-REPORT|SECOND-REPORT|THIRD-REPORT/g)).toEqual(["FIRST-REPORT", "SECOND-REPORT", "THIRD-REPORT"]);
}, 60_000);

test("two ends an unload left waiting are both recorded by the next instance", async () => {
	const { host, id, childId, task, load } = await startChild("Unloaded while two ends wait");
	await host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	await host.continueChild(id, childId);
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	const second = host.endSubagent(id, childId, "completed", "SECOND-REPORT");
	await host.continueChild(id, childId);
	const third = host.endSubagent(id, childId, "completed", "THIRD-REPORT");
	const reloaded = host.reload();
	const left = await until(() => host.system(id) === "");
	kataBehind.releaseCalls();
	expect(left).toBe(true);
	await Promise.all([reloaded, second, third]);
	await load();
	const reports = async () => (await commentsOf(qref(task))).join("\n").match(/FIRST-REPORT|SECOND-REPORT|THIRD-REPORT/g);
	expect(await poll(reports, found => !!found?.includes("THIRD-REPORT"), 15_000)).toEqual(["FIRST-REPORT", "SECOND-REPORT", "THIRD-REPORT"]);
}, 60_000);

test("a continued subagent that used its one tool and ended while its first exit settled is handed back", async () => {
	const { host, id, childId, task } = await startChild("One tool during the settle");
	kataBehind.holdCalls();
	kataBehind.forgetCalls();
	const first = host.endSubagent(id, childId, "completed", "FIRST-REPORT");
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	await host.continueChild(id, childId);
	await host.callTool(childId, "bash", { command: "echo on", description: "work" });
	const second = host.endSubagent(id, childId, "completed", "SECOND-REPORT");
	kataBehind.releaseCalls();
	await Promise.all([first, second]);
	const view = await show(qref(task));
	expect((view.labels ?? []).map((entry: any) => entry.label)).toContain("needs-review");
	expect((view.comments ?? []).map((comment: any) => comment.body).join("\n")).toContain("SECOND-REPORT");
}, 60_000);

test("a subagent dsh lists only after the lead read which agents run still has its end recorded", async () => {
	const { host, id, childId, task, load } = await startChild("Listed late");
	await host.reload();
	const next = await load();
	await next.endSubagent(id, childId, "completed", "UNLISTED-REPORT");
	await next.turnStopping(id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("UNLISTED-REPORT");
}, 60_000);

test("at an exit dsh unloads the app's fiber, with its agents still listed: every lead ends, audit and parent close included", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Closed before the exit", "pending"]));
	const { parent, children } = await planOf(id);
	await close(qref(children[0]));
	await host.callTool(id, "todo_write", todos(["Closed before the exit", "completed"]));
	await finish(host);
	expect(await statusOf(qref(parent))).toBe("closed");
	// Nothing owed: the record stays only for a resume, ended and not marked as ending, so no start ends it again.
	expect(savedLeads(storage).get(id)).toMatchObject({ ended: true });
	expect(savedLeads(storage).get(id)).not.toHaveProperty("ending");
});

test("the sweep leaves a session alone that this process resumes", async () => {
	const { storage, tasks, owing, children } = await leftBehind({ owing: 2 });
	const [resumedTask, sweptTask] = tasks;
	const host = dshHost({ cwd, config: { executable: wrapper, contract: false, liveInbox: false }, storage });
	hosts.push(host);
	// dsh still runs the resumed session's subagent when the plugin loads.
	host.live(children.get(owing[0])!, owing[0]);
	await host.start(dsh);
	// dsh creates the resumed session a little after it loads the plugin.
	await host.createLead(owing[0], "resume");
	// The teardown waits for the sweep and then leaves the running session as it is.
	await host.reload();
	hosts.splice(hosts.indexOf(host), 1);
	expect(host.errors).toEqual([]);
	expect(await heldBy(sweptTask)).toBeUndefined();
	expect(await heldBy(resumedTask)).toBe(AUTHOR);
});

test("a subagent that ended while the plugin was unloaded is ended when its lead is taken up", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Ends in the reload gap", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Ends in the reload gap".', description: "Ends in the reload gap", name: "gapchild" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.reload();
	// The child ends after the old instance unloaded and before the new one loads: no instance hears of it.
	await first.host.endSubagent(first.id, childId!, "completed", "GAP-REPORT");
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	await second.start(dsh);
	expect(await until(() => second.system(first.id).includes("Your todo_write list is mirrored into Kata"))).toBe(true);
	expect(await poll(async () => { await second.turnStopping(first.id); return (await commentsOf(qref(task))).join("\n"); }, text => /gapchild/.test(text), 20_000)).toMatch(/gapchild/);
}, 60_000);

test("an untracked subagent the lead saved nothing of keeps its report when it ends after a reload", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Left to the lead", "pending"]));
	const { parent } = await planOf(first.id);
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: `Look around; ${qref(parent)} is background.`, description: "Look around", name: "scout" });
	await first.host.step(childId!);
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(childId!, first.id);
	await second.start(dsh);
	await second.endSubagent(first.id, childId!, "completed", "UNSAVED-SCOUT-REPORT");
	await second.turnStopping(first.id);
	expect(await poll(async () => (await commentsOf(qref(parent))).join("\n"), text => text.includes("UNSAVED-SCOUT-REPORT"), 15_000)).toContain("UNSAVED-SCOUT-REPORT");
}, 60_000);

test("a session resumed after everything was done keeps its claimed issue, its finished items and the parent the plugin closed", async () => {
	const ref = `${PROJECT}#${await store.issue("Claimed epic for a resume")}`;
	await kata(["claim", ref, "--json"]);
	for (const claimed of [ref, undefined]) {
		const storage = new Map<string, Map<string, unknown>>();
		const { host, id } = await startLead({ ref: claimed, liveInbox: false }, storage);
		const item = `Finished before the resume ${claimed ? "claimed" : "automatic"}`;
		await host.callTool(id, "todo_write", todos([item, "pending"]));
		const parent = claimed ?? qref((await planOf(id)).parent);
		await close(qref((await show(parent)).children.find((c: any) => c.title === item)));
		await host.callTool(id, "todo_write", todos([item, "completed"]));
		await finish(host);
		const again = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
		hosts.push(again);
		await again.start(dsh);
		await again.createLead(id, "resume");
		expect((await again.callTool(id, "todo_write", todos([item, "completed"], [`${item}, followed up`, "pending"]))).denied).toBeUndefined();
		expect((await show(parent)).issue.status).toBe("open");
		expect((await show(parent)).children.map((c: any) => c.title).sort()).toEqual([item, `${item}, followed up`]);
		await finish(again);
	}
});

test("a start removes finished records past their keep time, five of them, and never one with open work", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const { host, id } = await startLead({ liveInbox: false }, storage);
	await host.callTool(id, "todo_write", todos(["Still open", "pending"]));
	host.dispose(id);
	await finish(host);
	const records = savedLeads(storage), open = records.get(id) as Record<string, unknown>;
	expect(open.endedAt).toBeUndefined();
	const longAgo = Date.now() - 40 * 86_400_000;
	for (let n = 0; n < 6; n++) records.set(`old-${n}`, { directory: cwd, entries: [], accepted: {}, ended: true, endedAt: longAgo });
	const again = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(again);
	await again.start(dsh);
	await again.createLead(`other-${id}`, "startup");
	expect(await until(() => [...savedLeads(storage).keys()].filter(key => key.startsWith("old-")).length === 1)).toBe(true);
	expect(savedLeads(storage).has(id)).toBe(true);
});
