import { expect, test } from "bun:test";
import { apply, createPlugin, name } from "../plugins/dsh/kata";

test("DeepSeek adapter exposes a native plugin entry and gates todo_write against the Kata plan", async () => {
	expect(name).toBe("kata");
	const handlers = new Map<string, (...args: any[]) => any>();
	const calls: string[][] = [];
	let closed = false;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			if (args[0] === "show") return { code: 0, stdout: JSON.stringify({ issue: { status: closed ? "closed" : "open" } }) };
			return { code: 0, stdout: "" };
		} },
	};
	const plugin = apply(ctx, { refGuard: false, liveInbox: false });
	expect(plugin.settings.executable).toBe("kata");
	const pre = handlers.get("tools/pre-execute")!;
	const allowed = await pre({ name: "todo_write", sessionId: "s1", arguments: { todos: [{ content: "ship adapter", status: "in_progress" }] } });
	expect(allowed).toBeUndefined();
	expect(calls.some(args => args.join(" ") === "todo start ship adapter")).toBe(true);
	closed = false;
	const denied = await pre({ name: "todo_write", sessionId: "s1", arguments: { todos: [{ content: "ship adapter", status: "completed" }] } });
	expect(denied.kind).toBe("deny");
	expect(denied.reason).toContain("still open");
	closed = true;
	const completed = await pre({ name: "todo_write", sessionId: "s1", arguments: { todos: [{ content: "ship adapter", status: "completed" }] } });
	expect(completed).toBeUndefined();
	expect(calls.some(args => args[0] === "todo" && args[1] === "done" && args[2] === "ship adapter")).toBe(true);
});

test("DeepSeek adapter remembers tasks accepted by todo_write", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const plan: { content: string; status: string; ref?: string }[] = [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }];
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: plan }) };
			if (args[0] === "todo" && (args[1] === "append" || args[1] === "init")) plan.push({ content: args.at(-1)!, status: "pending" });
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { refGuard: false, liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	await pre({ name: "todo_write", sessionId: "accepted-session", arguments: { todos: [{ content: "ship adapter", status: "pending" }, { content: "new task", status: "pending" }] } });
	const refused = await pre({ name: "todo_write", sessionId: "accepted-session", arguments: { todos: [{ content: "ship adapter", status: "pending" }] } });
	expect(refused).toMatchObject({ kind: "deny" });
	expect(refused.reason).toContain('"new task" is missing from the list');
});

test("DeepSeek adapter serializes concurrent todo_write mutations", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const plan: { content: string; status: string }[] = [];
	let appends = 0;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: plan }) };
			if (args[0] === "todo" && (args[1] === "append" || args[1] === "init")) { appends++; plan.push({ content: args.at(-1)!, status: "pending" }); }
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { refGuard: false, liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	const input = { todos: [{ content: "concurrent task", status: "pending" }] };
	const [first, second] = await Promise.all([
		pre({ name: "todo_write", sessionId: "todo-race", arguments: input }),
		pre({ name: "todo_write", sessionId: "todo-race", arguments: input }),
	]);
	expect(first).toBeUndefined();
	expect(second).toBeUndefined();
	expect(appends).toBe(1);
});

test("DeepSeek adapter refuses todo_write when a Kata mutation fails", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: "[]" };
			if (args[0] === "todo" && (args[1] === "append" || args[1] === "init")) throw new Error("transport unavailable");
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { refGuard: false, liveInbox: false });
	const denied = await handlers.get("tools/pre-execute")!({ name: "todo_write", sessionId: "mutation-failure", arguments: { todos: [{ content: "new task", status: "pending" }] } });
	expect(denied).toMatchObject({ kind: "deny" });
	expect(denied.reason).toContain("transport unavailable");
});

test("DeepSeek adapter applies lifecycle hooks and keeps native todo projection available", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const system: string[] = [];
	const calls: string[][] = [];
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		system: { add(text: string) { system.push(text); } },
		subprocess: { run: async (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			return { code: 0, stdout: "" };
		} },
	};
	const plugin = createPlugin(ctx, { liveInbox: false });
	expect(plugin.name).toBe("kata");
	await handlers.get("agent/created")!({ agent: { id: "s2" } });
	expect(system.join("\\n")).toContain("Kata contract");
	expect(calls.some(args => args.includes("attention-native") && args.includes("start"))).toBe(true);
	await handlers.get("agent/disposed")!({ agent: { id: "s2" } });
	expect(calls.some(args => args.includes("attention-native") && args.includes("end"))).toBe(true);
});

test("DeepSeek adapter uses Cordis session and lifecycle payloads for delegate metadata", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const calls: string[][] = [];
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			return { code: 0, stdout: "" };
		} },
	};
	const plugin = createPlugin(ctx, { liveInbox: false, ref: "demo#abcd" });
	await handlers.get("agent/created")!({ agent: { session: { id: "lead-session" } } });
	await handlers.get("tools/pre-execute")!({
		name: "subagent",
		id: "call-1",
		agent: { session: { id: "lead-session" } },
		arguments: { prompt: "ship adapter", description: "ship adapter" },
	});
	await handlers.get("subagent/start")!({ runId: "run-1", callId: "call-1", id: "child-session", parentSessionId: "lead-session" });
	await handlers.get("subagent/end")!({ runId: "run-1", id: "child-session", parentSessionId: "lead-session", stopReason: "completed" });
	expect(calls.some(args => args[0] === "claim" && args[1] === "demo#abcd")).toBe(true);
	expect(calls.some(args => args[0] === "meta" && args[1] === "set" && args[3] === "dsh.subagent_id" && args[4] === "child-session")).toBe(true);
	expect(calls.some(args => args[0] === "meta" && args[1] === "unset" && args[3] === "dsh.subagent_id")).toBe(true);
	await handlers.get("agent/disposed")!({ agent: { session: { id: "lead-session" } } });
});

test("DeepSeek adapter throttles inbox reads and emits Cordis user message blocks", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	let reads = 0;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "inbox") { reads++; return { code: 0, stdout: "incoming" }; }
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { refGuard: false });
	const step = handlers.get("agent/pre-step")!;
	const first = await step({ agent: { session: { id: "inbox-session" } }, messages: [] }, async () => ({ kind: "accept", messages: [] }));
	const second = await step({ agent: { session: { id: "inbox-session" } }, messages: [] }, async () => ({ kind: "accept", messages: [] }));
	expect(reads).toBe(1);
	expect(first.messages[0]).toMatchObject({ role: "user", content: [{ type: "text", text: "incoming" }] });
	expect(second.messages).toEqual([]);
});

test("DeepSeek adapter continues post-execute middleware and injects inbox messages", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	let continued = false;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => args[0] === "inbox" ? { code: 0, stdout: "child update" } : { code: 0, stdout: "" } },
	};
	createPlugin(ctx, { refGuard: false });
	const post = handlers.get("tools/post-execute")!;
	const result = await post({ name: "bash", sessionId: "post-session" }, async () => {
		continued = true;
		return { kind: "accept", additionalContexts: [] };
	});
	expect(continued).toBe(true);
	expect(result.additionalContexts[0]).toMatchObject({ role: "user", content: [{ type: "text", text: "child update" }] });
});

test("DeepSeek adapter does not bind an uncorrelated subagent start", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const claims: string[][] = [];
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			claims.push(args);
			if (args[0] === "todo" && args[1] === "view") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { liveInbox: false, ref: "demo#abcd" });
	const pre = handlers.get("tools/pre-execute")!;
	await pre({ name: "subagent", id: "call-1", sessionId: "lead", arguments: { prompt: "ship adapter" } });
	await pre({ name: "subagent", id: "call-2", sessionId: "lead", arguments: { prompt: "ship adapter" } });
	await handlers.get("subagent/start")!({ runId: "run-x", id: "child-x", parentSessionId: "lead" });
	expect(claims.some(args => args[0] === "claim")).toBe(false);
	await handlers.get("subagent/start")!({ runId: "run-1", callId: "call-1", id: "child-1", parentSessionId: "lead" });
	expect(claims.some(args => args[0] === "claim" && args[1] === "demo#abcd")).toBe(true);
});

test("DeepSeek adapter requires explicit teammate attribution for shell Kata calls", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async () => ({ code: 0, stdout: "[]" }) },
	};
	createPlugin(ctx, { liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	const denied = await pre({ name: "bash", sessionId: "shell-session", arguments: { command: "kata close demo#abcd --done" } });
	expect(denied).toMatchObject({ kind: "deny" });
	const allowed = await pre({ name: "bash", sessionId: "shell-session", arguments: { command: "KATA_TEAMMATE=dsh-shell-session kata close demo#abcd --done" } });
	expect(allowed).toBeUndefined();
});

test("DeepSeek adapter matches shell teammate values exactly", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => args[0] === "todo" ? { code: 0, stdout: "[]" } : { code: 0, stdout: "" } },
	};
	createPlugin(ctx, { liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	for (const command of [
		"KATA_TEAMMATE=other kata show demo#abcd",
		"kata --teammate other show demo#abcd",
		"KATA_TEAMMATE=dsh-exact-extra kata show demo#abcd",
	]) {
		const denied = await pre({ name: "bash", sessionId: "exact-session", arguments: { command } });
		expect(denied).toMatchObject({ kind: "deny" });
	}
	const allowed = await pre({ name: "bash", sessionId: "exact-session", arguments: { command: "KATA_TEAMMATE=dsh-exact-session kata show demo#abcd" } });
	expect(allowed).toBeUndefined();
});

test("DeepSeek adapter serializes plan reads and deduplicates concurrent delegate bindings", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	let release!: () => void;
	const gate = new Promise<void>(resolve => { release = resolve; });
	let reads = 0;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo") { reads++; await gate; return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) }; }
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	const first = pre({ name: "subagent", id: "concurrent-a", sessionId: "concurrent-lead", arguments: { prompt: "ship adapter" } });
	const second = pre({ name: "subagent", id: "concurrent-b", sessionId: "concurrent-lead", arguments: { prompt: "ship adapter" } });
	await Promise.resolve();
	release();
	const [firstResult, secondResult] = await Promise.all([first, second]);
	expect(reads).toBe(1);
	expect(firstResult).toBeUndefined();
	expect(secondResult).toMatchObject({ kind: "deny" });
});

test("DeepSeek adapter refreshes the plan before guarding and fails closed on read errors", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	let valid = true;
	let reads = 0;
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo") { reads++; return valid ? { code: 0, stdout: "[]" } : { code: 1, stdout: "", stderr: "unavailable" }; }
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { liveInbox: false });
	const pre = handlers.get("tools/pre-execute")!;
	const allowed = await pre({ name: "bash", sessionId: "refresh-lead", arguments: { command: "KATA_TEAMMATE=dsh-refresh-lead kata show demo#abcd" } });
	expect(allowed).toBeUndefined();
	valid = false;
	const denied = await pre({ name: "bash", sessionId: "refresh-lead", arguments: { command: "KATA_TEAMMATE=dsh-refresh-lead kata show demo#abcd" } });
	expect(denied).toMatchObject({ kind: "deny" });
	expect(denied.reason).toContain("plan could not be read");
	expect(reads).toBe(2);
});

test("DeepSeek adapter clears active delegate teammate state on disposal", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			if (args[0] === "todo") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { liveInbox: false, ref: "demo#abcd", teammate: "configured-lead" });
	const pre = handlers.get("tools/pre-execute")!;
	await pre({ name: "subagent", id: "dispose-call", sessionId: "dispose-lead", arguments: { prompt: "ship adapter" } });
	await handlers.get("subagent/start")!({ runId: "dispose-run", callId: "dispose-call", id: "dispose-child", parentSessionId: "dispose-lead" });
	await handlers.get("agent/disposed")!({ agent: { session: { id: "dispose-lead" } } });
	const allowed = await pre({ name: "bash", sessionId: "dispose-child", arguments: { command: "KATA_TEAMMATE=configured-lead kata show demo#abcd" } });
	expect(allowed).toBeUndefined();
});

test("DeepSeek adapter does not bind a delegate when Kata refuses its claim", async () => {
	const handlers = new Map<string, (...args: any[]) => any>();
	const calls: string[][] = [];
	const ctx = {
		on(event: string, handler: (...args: any[]) => any) { handlers.set(event, handler); },
		subprocess: { run: async (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] === "todo") return { code: 0, stdout: JSON.stringify({ tasks: [{ content: "ship adapter", status: "pending", ref: "demo#abcd" }] }) };
			if (args[0] === "claim") return { code: 1, stdout: "", stderr: "held" };
			return { code: 0, stdout: "" };
		} },
	};
	createPlugin(ctx, { liveInbox: false, ref: "demo#abcd" });
	const pre = handlers.get("tools/pre-execute")!;
	await pre({ name: "subagent", id: "claim-call", sessionId: "claim-lead", arguments: { prompt: "ship adapter" } });
	await handlers.get("subagent/start")!({ runId: "claim-run", callId: "claim-call", id: "claim-child", parentSessionId: "claim-lead" });
	expect(calls.some(args => args[0] === "claim")).toBe(true);
	expect(calls.some(args => args[0] === "meta")).toBe(false);
	await handlers.get("subagent/end")!({ runId: "claim-run", id: "claim-child", parentSessionId: "claim-lead" });
	expect(calls.some(args => args[0] === "meta")).toBe(false);
});
