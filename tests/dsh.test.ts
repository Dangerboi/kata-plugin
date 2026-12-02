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
		subprocess: { run: async (_file: string, args: string[]) => { calls.push(args); return { code: 0, stdout: "" }; } },
	};
	const plugin = createPlugin(ctx, { liveInbox: false });
	expect(plugin.name).toBe("kata");
	await handlers.get("agent/created")!({ agent: { id: "s2" } });
	expect(system.join("\\n")).toContain("Kata contract");
	expect(calls.some(args => args.includes("attention-native") && args.includes("start"))).toBe(true);
	await handlers.get("agent/disposed")!({ agent: { id: "s2" } });
	expect(calls.some(args => args.includes("attention-native") && args.includes("end"))).toBe(true);
});
