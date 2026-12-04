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
