import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { realKata } from "../support/kata-fixture";
import { ompHost } from "./omp-host";
import { testKataMeets } from "../support/kata-version";

const { cwd, run, env, binary, issue, show } = realKata({ prefix: "omp-delegate-shell", author: "actor-a", project: "ompshell" });

async function rewrite(command: string, agentId: string, sid: string) {
  const app = ompHost({ run: args => run(args), cwd, sid });
  await app.event("session_start");
  const sub = { ...app.ctx, agent: { kind: "sub", id: agentId } };
  const out = await app.event("tool_call", { toolName: "bash", input: { command } }, sub);
  return out.input.command as string;
}

test("a delegate with no record runs Kata under a teammate salted by the lead's session", async () => {
  const teammate = (command: string) => /--teammate '([^']+)'/.exec(command)?.[1];
  const first = teammate(await rewrite("kata show ab12", "scout-x", "omp-shell-lead-1"));
  const second = teammate(await rewrite("kata show ab12", "scout-x", "omp-shell-lead-2"));
  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  expect(first).not.toBe(second);
});

test("a delegate's Kata calls run as the lead's actor whatever USER its command sets, also behind env -u KATA_AUTHOR", async () => {
  const ref = `ompshell#${await issue("Pinned actor")}`;
  // The delegate's shell has no KATA_AUTHOR of its own: Kata would take the actor from USER.
  const shell: NodeJS.ProcessEnv = { ...env, USER: "shell-user", PATH: `${path.dirname(binary)}${path.delimiter}${env.PATH}` };
  delete shell.KATA_AUTHOR;
  for (const command of [`USER=intruder kata comment ${ref} --body first`, `env -u KATA_AUTHOR USER=intruder kata comment ${ref} --body second`]) {
    const rewritten = await rewrite(command, "scout-actor", "omp-shell-actor");
    await promisify(execFile)("bash", ["-c", rewritten], { cwd, env: shell });
  }
  expect(((await show(ref)).comments ?? []).map((c: any) => [c.body, c.author])).toEqual([["first", "actor-a"], ["second", "actor-a"]]);
});

test("a delegate's Kata call that names no ref is pinned to the daemon's actor when whoami names one, the local author otherwise", async () => {
  const pinned = async (reply: unknown) => {
    const app = ompHost({ run: args => run(args), cwd, sid: `omp-shell-whoami-${Math.random()}`,
      before: (args: string[]) => args[0] === "whoami" ? { code: 0, stdout: JSON.stringify(reply), stderr: "" } : undefined });
    await app.event("session_start");
    const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-whoami" } };
    return (await app.event("tool_call", { toolName: "bash", input: { command: "kata list" } }, sub)).input.command as string;
  };
  expect(await pinned({ actor: "token-actor", source: "daemon", client_actor: "actor-a", client_source: "env" })).toContain("KATA_AUTHOR='token-actor'");
  expect(await pinned({ actor: "actor-a", source: "env" })).toContain("KATA_AUTHOR='actor-a'");
});

// A delegate's Kata MCP create and comment run under its teammate, direct or in omp's bash form; the lead's calls are left alone, and a delegate's claim, close and other issue writes carry it on Kata 0.27 or later.
async function mcpCalls(sid: string, tools?: any[]) {
  const app = ompHost({ run: args => run(args), cwd, sid, ...tools && { tools } });
  await app.event("session_start");
  const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-mcp" } };
  const teammate = /--teammate '([^']+)'/.exec((await app.event("tool_call", { toolName: "bash", input: { command: "kata show ab12" } }, sub)).input.command)![1];
  const direct = (toolName: string, input: object, ctx: any = sub) => app.event("tool_call", { toolName, input }, ctx);
  return { app, sub, teammate, direct, bash: async (command: string, ctx: any = sub) => (await app.event("tool_call", { toolName: "bash", input: { command } }, ctx))?.input?.command ?? command };
}
const create = { title: "Found a bug", idempotency_key: "k1" };
const comment = { ref: "ab12", body: "progress", idempotency_key: "k2", reply_to: "c:1", kind: "note" };
const notify = { ref: "ab12", to: "boss", message: "done", re: "c:1" };

test("a delegate's direct mcp__kata_create and mcp__kata_comment carry its teammate, overwriting another one, and so do claim, close and the other issue writes", async () => {
  const { teammate, direct } = await mcpCalls("omp-mcp-direct");
  expect((await direct("mcp__kata_create", create)).input).toEqual({ ...create, teammate });
  expect((await direct("mcp__kata_comment", comment)).input).toEqual({ ...comment, teammate });
  expect((await direct("mcp__kata_create", { ...create, teammate: "somebody-else", project: "omptest" })).input).toEqual({ ...create, teammate, project: "omptest" });
  expect(await direct("mcp__kata_create", { ...create, teammate })).toBeUndefined();
  expect((await direct("mcp__kata_notify", notify)).input).toEqual({ ...notify, teammate });
  expect((await direct("mcp__kata_notify", { ref: "ab12", broadcast: true, message: "m", teammates: true })).input).toEqual({ ref: "ab12", broadcast: true, message: "m", teammates: true, teammate });
  expect(await direct("mcp__kata_notify", { ref: "ab12", to: "boss", clear: true })).toBeUndefined();
  // From Kata 0.27 every issue write is the delegate's; before it the call is left as written.
  const since = testKataMeets("0.27.0");
  const close = { ref: "ab12", reason: "done", message: "m", evidence: [] };
  const claimed = await direct("mcp__kata_claim", { ref: "ab12" });
  const closed = await direct("mcp__kata_close", { ...close, teammate: "somebody-else" });
  const labelled = await direct("mcp__kata_set_label", { ref: "ab12", label: "bug", present: true });
  if (since) {
    expect(claimed.input).toEqual({ ref: "ab12", teammate });
    expect(closed.input).toEqual({ ...close, teammate });
    expect(labelled.input).toEqual({ ref: "ab12", label: "bug", present: true, teammate });
  } else {
    expect([claimed, closed, labelled]).toEqual([undefined, undefined, undefined]);
  }
  expect(await direct("mcp__kata_show", { ref: "ab12" })).toBeUndefined();
  expect(await direct("x_kata_create", { name: "widget" })).toBeUndefined();
});

test("a delegate's direct create or comment gets its teammate unless omp lists the tool without Kata's schema, another server's look-alike; an unlisted tool is judged by name and input", async () => {
  const schema = (required: string[], extra: string[]) => ({ type: "object", required, properties: Object.fromEntries([...required, ...extra].map(key => [key, {}])) });
  const app = ompHost({ run: args => run(args), cwd, sid: "omp-mcp-schema", tools: [
    { name: "mcp__kata_create", parameters: schema(["title", "idempotency_key"], ["teammate"]) },
    { name: "mcp__kata_comment", parameters: schema(["ref", "body", "idempotency_key"], ["teammate"]) },
    { name: "mcp__kata_notify", parameters: schema(["ref"], ["to", "message", "teammate"]) },
    { name: "mcp__other_kata_notify", parameters: schema(["ref"], ["to", "message"]) },
    { name: "mcp__other_kata_create", parameters: schema(["title", "idempotency_key"], []) },
  ] });
  await app.event("session_start");
  const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-mcp-schema" } };
  const direct = (toolName: string, input: object) => app.event("tool_call", { toolName, input }, sub);
  expect((await direct("mcp__kata_create", create)).input.teammate).toBeTruthy();
  expect((await direct("mcp__kata_comment", comment)).input.teammate).toBeTruthy();
  expect((await direct("mcp__kata_notify", notify)).input.teammate).toBeTruthy();
  expect(await direct("mcp__other_kata_notify", notify)).toBeUndefined();
  expect(await direct("mcp__other_kata_create", create)).toBeUndefined();
  expect((await direct("mcp__unlisted_kata_create", create)).input.teammate).toBeTruthy();
});

test("omp's tool list is read only for a delegate's call that looks like a Kata create or comment", async () => {
  const tools: any[] = [{ name: "mcp__kata_create", parameters: { type: "object", required: ["title", "idempotency_key"], properties: { title: {}, idempotency_key: {}, teammate: {} } } }];
  let reads = 0;
  const app = ompHost({ run: args => run(args), cwd, sid: "omp-mcp-reads", get tools() { reads++; return tools; } });
  await app.event("session_start");
  const asked = reads;
  const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-mcp-reads" } };
  for (const [toolName, input] of [["read", { path: "a.ts" }], ["mcp__kata_claim", {}], ["mcp__kata_create", { name: "widget" }]] as const) await app.event("tool_call", { toolName, input }, sub);
  expect(reads).toBe(asked);
  await app.event("tool_call", { toolName: "mcp__kata_create", input: create }, sub);
  expect(reads).toBe(asked + 1);
});

test("a delegate's mcp__kata_comment in bash gains --teammate once, replacing another; so do claim and close, while a read and a call behind a program prefix stay as written", async () => {
  const { teammate, bash } = await mcpCalls("omp-mcp-bash", ["claim", "close"].map(verb => ({ name: `mcp__kata_${verb}`, parameters: { type: "object", required: ["ref"], properties: { ref: {}, teammate: {} } } })));
  const once = await bash("mcp__kata_comment ab12 --body hi");
  expect(once).toBe(`mcp__kata_comment --teammate '${teammate}' ab12 --body hi`);
  expect(await bash(once)).toBe(once);
  expect(await bash("mcp__kata_comment ab12 --teammate somebody-else --body hi")).not.toContain("somebody-else");
  expect(await bash("mcp__kata_create -j '{\"title\":\"T\"}'")).toBe(`mcp__kata_create --teammate '${teammate}' -j '{"title":"T"}'`);
  // Checked live on omp 19.4.1: the builtin merges `--teammate` with `-j` and `@file` input, and the issue or comment carries it.
  expect(await bash("mcp__kata_notify ab12 --to boss --message hi --teammate somebody-else")).toBe(`mcp__kata_notify --teammate '${teammate}' ab12 --to boss --message hi `);
  expect(await bash("mcp__kata_comment @body.json")).toBe(`mcp__kata_comment --teammate '${teammate}' @body.json`);
  expect(await bash("mcp__kata_create @c.json --teammate somebody-else")).toBe(`mcp__kata_create --teammate '${teammate}' @c.json `);
  const since = testKataMeets("0.27.0");
  expect(await bash("mcp__kata_claim ab12")).toBe(since ? `mcp__kata_claim --teammate '${teammate}' ab12` : "mcp__kata_claim ab12");
  expect(await bash("mcp__kata_close ab12 --reason done")).toBe(since ? `mcp__kata_close --teammate '${teammate}' ab12 --reason done` : "mcp__kata_close ab12 --reason done");
  for (const command of ["mcp__kata_show ab12", "env KATA_TEAMMATE=x mcp__kata_create 'T'", "nohup mcp__kata_comment ab12 --body hi"]) expect(await bash(command)).toBe(command);
  // omp runs the builtin behind assignments, `!`, `time`, `command` and reserved words, so each gets the pin.
  const pinned = (rest: string) => `mcp__kata_comment --teammate '${teammate}' ${rest}`;
  expect(await bash("FOO=1 mcp__kata_comment ab12 --body hi")).toBe(`FOO=1 ${pinned("ab12 --body hi")}`);
  expect(await bash("time mcp__kata_comment ab12 --body hi")).toBe(`time ${pinned("ab12 --body hi")}`);
  expect(await bash("command mcp__kata_comment ab12 --body hi")).toBe(`command ${pinned("ab12 --body hi")}`);
  expect(await bash("if mcp__kata_comment ab12 --body hi; then echo ok; fi")).toBe(`if ${pinned("ab12 --body hi")}; then echo ok; fi`);
  expect(await bash("for i in 1; do mcp__kata_create 'T' --idempotency-key k; done")).toBe(`for i in 1; do mcp__kata_create --teammate '${teammate}' 'T' --idempotency-key k; done`);
});

test("a delegate's bash-form close gets --teammate only when omp lists the tool with a teammate property; unlisted or listed without one, it stays as written", async () => {
  const since = testKataMeets("0.27.0");
  const listed = (properties: string[]) => ({ type: "object", required: ["ref"], properties: Object.fromEntries(properties.map(key => [key, {}])) });
  const bashWith = async (sid: string, tools?: any[]) => {
    const app = ompHost({ run: args => run(args), cwd, sid, ...tools && { tools } });
    await app.event("session_start");
    const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-mcp-listed" } };
    return async (command: string) => (await app.event("tool_call", { toolName: "bash", input: { command } }, sub))?.input?.command ?? command;
  };
  const close = "mcp__kata_close ab12 --reason done";
  expect(await (await bashWith("omp-mcp-listed-0", [{ name: "mcp__kata_close", parameters: listed(["ref", "reason"]) }]))(close)).toBe(close);
  expect(await (await bashWith("omp-mcp-listed-1"))(close)).toBe(close);
  const carried = await (await bashWith("omp-mcp-listed-2", [{ name: "mcp__kata_close", parameters: listed(["ref", "reason", "teammate"]) }]))(close);
  if (since) expect(carried).toMatch(/^mcp__kata_close --teammate '[^']+' ab12 --reason done$/);
  else expect(carried).toBe(close);
});

test("a delegate's MCP pin is local: it still applies when every Kata call fails", async () => {
  const app = ompHost({ run: () => { throw new Error("Kata is down"); }, cwd, sid: "omp-mcp-down" });
  await app.event("session_start");
  const sub = { ...app.ctx, agent: { kind: "sub", id: "scout-down" } };
  const out = await app.event("tool_call", { toolName: "mcp__kata_create", input: create }, sub);
  expect(out?.input?.teammate).toMatch(/^[a-z0-9._-]+$/);
  expect((await app.event("tool_call", { toolName: "mcp__kata_notify", input: notify }, sub))?.input?.teammate).toMatch(/^[a-z0-9._-]+$/);
});

test("a delegate's shell `kata create` carries its teammate, as its MCP create does", async () => {
  const out = await rewrite("kata create 'Found a bug' --json", "scout-create", "omp-shell-create");
  expect(out).toMatch(/kata --teammate '[^']+' create /);
});

test("the lead's mcp__kata_create and mcp__kata_comment are untouched", async () => {
  const { app, direct, bash } = await mcpCalls("omp-mcp-lead");
  expect(await direct("mcp__kata_create", create, app.ctx)).toBeUndefined();
  expect(await direct("mcp__kata_notify", notify, app.ctx)).toBeUndefined();
  expect(await bash("mcp__kata_notify ab12 --to boss --message hi", app.ctx)).toBe("mcp__kata_notify ab12 --to boss --message hi");
  expect(await bash("mcp__kata_comment ab12 --body hi", app.ctx)).toBe("mcp__kata_comment ab12 --body hi");
});
