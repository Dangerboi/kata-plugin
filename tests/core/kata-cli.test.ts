import { expect, test } from "bun:test";
import { createKata, MINIMUM_VERSION, NO_JOB, reasonOf, type ConfiguredValues } from "../../core/kata-cli";
import { closeEnv, type Exec } from "../../core/platform";
import { itemTicket } from "../../core/refs";
import { nodePlatform } from "../../core/node-host";

// Counts the `kata show` calls that reach Kata, and keeps the context each call was handed; every other call succeeds with an empty issue.
function client() {
  const shows: string[] = [], contexts: unknown[] = [];
  const exec: Exec = async (_file, args, options) => {
    if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) };
    contexts.push(options.ctx);
    if (args[0] === "show") shows.push(args[1]);
    return { code: 0, stdout: JSON.stringify({ issue: { short_id: args[1], revision: shows.length } }) };
  };
  const kata = createKata({ path: nodePlatform.path, exec, executable: "/fixture/kata", teammate: () => undefined, ctx: () => "latest", session: () => "session", debug() {} });
  return { kata, shows, contexts };
}

test("an operation reads an issue once until something in the process writes; outside one, every read reaches Kata", async () => {
  const { kata, shows } = client();
  const other = client().kata;
  await kata.operation(NO_JOB, async job => {
    await kata.show(job, "p#a", "/w");
    await kata.show(job, "p#a", "/w");
    expect(shows).toEqual(["p#a"]);
    await other.run(NO_JOB, ["meta", "set", "p#a", "k", "v"], "/w");
    expect((await kata.show(job, "p#a", "/w")).issue.revision).toBe(2);
    expect((await kata.show(kata.fresh(job), "p#a", "/w")).issue.revision).toBe(3);
  });
  await kata.show(NO_JOB, "p#a", "/w");
  await kata.show(NO_JOB, "p#a", "/w");
  expect(shows).toEqual(["p#a", "p#a", "p#a", "p#a", "p#a"]);
});

test("an operation reads a list once until a write, a refused list is asked again, and a fresh read always reaches Kata", async () => {
  const lists: string[] = [];
  let refuse = true;
  const exec: Exec = async (_file, args) => {
    if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) };
    if (args[0] !== "list") return { code: 0, stdout: "{}" };
    lists.push(args[args.indexOf("--label") + 1]!);
    if (args.includes("refused") && refuse) { refuse = false; return { code: 4, stdout: "", stderr: JSON.stringify({ error: { code: "project_not_initialized", message: "no project" } }) }; }
    return { code: 0, stdout: JSON.stringify({ issues: [], read: lists.length }) };
  };
  const kata = createKata({ path: nodePlatform.path, exec, executable: "/fixture/kata", teammate: () => undefined, ctx: () => "latest", session: () => "session", debug() {} });
  const list = async (job: Parameters<typeof kata.run>[0], label: string) => JSON.parse(await kata.run(job, ["list", "--label", label], "/w")).read as number;
  await kata.operation(NO_JOB, async job => {
    expect([await list(job, "plan"), await list(job, "plan"), await list(job, "other")]).toEqual([1, 1, 2]);
    await kata.run(job, ["meta", "set", "p#a", "k", "v"], "/w");
    expect(await list(job, "plan")).toBe(3);
    expect(await list(kata.fresh(job), "plan")).toBe(4);
    await expect(list(job, "refused")).rejects.toThrow();
    expect(await list(job, "refused")).toBe(6);
  });
  expect(lists).toEqual(["plan", "other", "plan", "plan", "refused", "refused"]);
});

test("a call that names its own teammate is not given the session's, which Kata would take instead", () => {
  const kata = createKata({ path: nodePlatform.path, exec: async () => ({ code: 0, stdout: "" }), executable: "kata", teammate: () => "lead-1", ctx: () => "latest", session: () => "session", debug() {} });
  const teammates = (args: string[]) => kata.argv(args, "/w").filter((_, i, all) => all[i - 1] === "--teammate");
  expect(teammates(["comment", "p#a", "--teammate", "agent-1", "--body", "done"])).toEqual(["agent-1"]);
  expect(teammates(["comment", "p#a", "--body", "done"])).toEqual(["lead-1"]);
});

test("a job held after its operation ended reads Kata again", async () => {
  const { kata, shows } = client();
  // Like a retry timer armed during a tool call: the callback holds the operation's job.
  const gate = Promise.withResolvers<void>();
  let later!: Promise<unknown>;
  await kata.operation(NO_JOB, async job => {
    await kata.show(job, "p#a", "/w");
    later = gate.promise.then(() => kata.show(job, "p#a", "/w"));
  });
  gate.resolve();
  await later;
  expect(shows).toEqual(["p#a", "p#a"]);
});

test("a call outside an open operation never reuses its reads, and runs with the latest context", async () => {
  const { kata, shows, contexts } = client();
  const gate = Promise.withResolvers<void>();
  const open = kata.operation({ ctx: "call" }, async job => {
    await kata.show(job, "p#a", "/w");
    await gate.promise;
    await kata.show(job, "p#a", "/w");
  });
  // An event handler beside the operation: same issue, another identity.
  await kata.show(NO_JOB, "p#a", "/w");
  gate.resolve();
  await open;
  expect(shows).toEqual(["p#a", "p#a"]);
  expect(contexts).toEqual(["call", "latest"]);
});

test("a call carries the context of its job, kept by an operation started from it", async () => {
  const { kata, contexts } = client();
  await kata.operation({ ctx: "call" }, job => kata.run(job, ["list"], "/w"));
  await kata.run({ ctx: "other" }, ["list"], "/w");
  await kata.run(NO_JOB, ["list"], "/w");
  expect(contexts).toEqual(["call", "other", "latest"]);
});

// The switch is the host's environment, not the process's.
const host = (value?: string) => ({ get: (name: string) => name === "KATA_CLOSE_TRANSCRIPT_ENABLED" ? value : undefined });
test("only a close carries the transcript environment: the switch is passed only when the host set it, and a close with no known session switches recording off", () => {
  const env = host();
  expect(closeEnv(env, ["show", "ab12"], "omp", "child")).toBeUndefined();
  expect(closeEnv(env, ["comment", "ab12"], "omp", undefined)).toBeUndefined();
  expect(closeEnv(env, ["close", "ab12"], "omp", "child")).toEqual({ KATA_TRANSCRIPT_AGENT: "omp", KATA_TRANSCRIPT_SESSION_ID: "child" });
  expect(closeEnv(host("auto"), ["close", "ab12"], "omp", "child")).toMatchObject({ KATA_CLOSE_TRANSCRIPT_ENABLED: "auto" });
  expect(closeEnv(host(""), ["close", "ab12"], "omp", "child")).toMatchObject({ KATA_CLOSE_TRANSCRIPT_ENABLED: "" });
  expect(closeEnv(host("false"), ["close", "ab12"], "omp", "child")).toMatchObject({ KATA_TRANSCRIPT_SESSION_ID: "child", KATA_CLOSE_TRANSCRIPT_ENABLED: "false" });
  expect(closeEnv(env, ["close", "ab12"], "omp", undefined)).toEqual({ KATA_CLOSE_TRANSCRIPT_ENABLED: "false" });
});


test("a call Kata refuses over a configured ref, project or teammate names the variable or option behind it", async () => {
  const refusal = (exit: number, error: Record<string, unknown>): Exec => async (_file, args) => args[0] === "version"
    ? { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) }
    : { code: exit, stdout: "", stderr: JSON.stringify({ error }) };
  const failure = (exit: number, error: Record<string, unknown>, configured: ConfiguredValues, args: string[]) =>
    createKata({ path: nodePlatform.path, exec: refusal(exit, error), executable: "kata", teammate: () => undefined, ctx: () => "latest", session: () => "session", debug() {}, configured: () => configured })
      .run(NO_JOB, args, "/w").then(() => "", (thrown: Error) => thrown.message);
  const ref = { name: "KATA_REF", value: "zzzz" }, project = { name: "the defaultProject option", value: "takeinit" }, teammate = { name: "KATA_TEAMMATE", value: "a b" };
  const missing = { code: "issue_not_found", message: "issue not found" };
  expect(await failure(4, missing, { ref }, ["show", "zzzz"])).toContain('(check KATA_REF="zzzz")');
  expect(await failure(4, { code: "project_not_initialized", message: "project takeinit is not registered", data: { project: "takeinit" } }, { ref, project }, ["create", "x", "--project", "takeinit"]))
    .toContain('(check the defaultProject option="takeinit")');
  expect(await failure(3, { message: "teammate must be 1-64 ASCII letters" }, { teammate }, ["list"])).toContain('(check KATA_TEAMMATE="a b")');
  expect(await failure(4, missing, { ref, project, teammate: { name: "KATA_TEAMMATE", value: "ok" } }, ["show", "other"])).not.toContain("check");
});

test("a reason cut short keeps the variable to check after Kata's words", async () => {
  const exec: Exec = async (_file, args) => args[0] === "version"
    ? { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) }
    : { code: 4, stdout: "", stderr: JSON.stringify({ error: { code: "issue_not_found", message: "not found ".repeat(40) } }) };
  const error = await createKata({ path: nodePlatform.path, exec, executable: "kata", teammate: () => undefined, ctx: () => "latest", session: () => "session", debug() {}, configured: () => ({ ref: { name: "KATA_REF", value: "zzzz" } }) })
    .run(NO_JOB, ["show", "zzzz"], "/w").then(() => undefined, (thrown: unknown) => thrown);
  const reason = reasonOf(error, 40);
  expect(reason).toEndWith(' (check KATA_REF="zzzz")');
  expect(reason.length).toBe(40 + ' (check KATA_REF="zzzz")'.length);
});

// One client over its own project list, as each core has.
function listing(...projects: string[]) {
  const store = { names: projects, reads: 0, broken: false };
  const exec: Exec = async (_file, args) => {
    if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) };
    store.reads++;
    return store.broken ? { code: 1, stdout: "", stderr: "list refused" } : { code: 0, stdout: JSON.stringify({ projects: store.names.map((name, id) => ({ id, name })) }) };
  };
  const kata = createKata({ path: nodePlatform.path, exec, executable: "/fixture/kata", teammate: () => undefined, ctx: () => undefined, session: () => "session", debug() {} });
  return { kata, store };
}

test("a name the held list lacks reads it again once per operation, and a dropped list is read again", async () => {
  const { kata, store } = listing("w");
  await kata.learnNames(NO_JOB, ["plain", "See issue ", undefined], "/w");
  expect(store.reads).toBe(0);
  await kata.projects(NO_JOB, "/w");
  await kata.operation(NO_JOB, async job => {
    await kata.learnNames(job, ["Late App", "Claim App"], "/w");
    await kata.learnNames(job, ["Claim App"], "/w");
  });
  expect(store.reads).toBe(2);
  store.names = ["w", "Late App"];
  await kata.operation(NO_JOB, job => kata.learnNames(job, ["Late App"], "/w"));
  await kata.operation(NO_JOB, job => kata.learnNames(job, ["Late App"], "/w"));
  expect(store.reads).toBe(3);
  store.names = ["w", "Renamed App"];
  kata.forgetProjects();
  await kata.learnNames(NO_JOB, ["Late App"], "/w");
  expect([...kata.names().listed]).toEqual(["w", "Renamed App"]);
  expect([...kata.names().earlier]).toContain("Late App");
  store.broken = true;
  await expect(kata.learnNames(NO_JOB, ["Other App"], "/w")).rejects.toThrow("list refused");
});

// A client whose list reads answer when the test says so.
function deferred() {
  const answers: ((names: string[]) => void)[] = [], arrived = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const exec: Exec = async (_file, args) => {
    if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }) };
    const { promise, resolve } = Promise.withResolvers<string[]>();
    answers.push(resolve);
    arrived[answers.length - 1]!.resolve();
    const names = await promise;
    return { code: 0, stdout: JSON.stringify({ projects: names.map((name, id) => ({ id, name })) }) };
  };
  const kata = createKata({ path: nodePlatform.path, exec, executable: "/fixture/kata", teammate: () => undefined, ctx: () => undefined, session: () => "session", debug() {} });
  // Awaits the read itself, so one that never starts times the test out instead of spinning.
  const started = (count: number) => arrived[count - 1]!.promise;
  return { kata, answers, started };
}

test("of two overlapping reads for a plan item, the older answer is not held", async () => {
  const { kata, answers, started } = deferred();
  const older = kata.learnNames(NO_JOB, ["Late App"], "/w");
  await started(1);
  const newer = kata.learnNames(NO_JOB, ["Late App"], "/w");
  await started(2);
  answers[1]!(["Renamed App"]);
  await newer;
  answers[0]!(["Late App"]);
  await older;
  expect((await kata.projects(NO_JOB, "/w")).map(p => p.name)).toEqual(["Renamed App"]);
});

test("a read of the list that answers after a later one is not held", async () => {
  const { kata, answers, started } = deferred();
  const older = kata.learnNames(NO_JOB, ["Late App"], "/w");
  await started(1);
  const newer = kata.projects(NO_JOB, "/w", true);
  await started(2);
  answers[1]!(["Renamed App"]);
  await newer;
  answers[0]!(["Late App"]);
  await older;
  expect((await kata.projects(NO_JOB, "/w")).map(p => p.name)).toEqual(["Renamed App"]);
  expect([...kata.names().listed]).toEqual(["Renamed App"]);
});

test("two clients in one process keep the names each listed", async () => {
  const one = listing("Late App"), two = listing("Claim App");
  await one.kata.learnNames(NO_JOB, ["Late App"], "/w");
  await two.kata.learnNames(NO_JOB, ["Claim App"], "/w");
  expect(itemTicket("Late App#ab12: fix it", one.kata.names())?.ref).toBe("Late App#ab12");
  expect(itemTicket("Claim App#ab12: fix it", one.kata.names())).toBeUndefined();
  expect(itemTicket("Late App#ab12: fix it", two.kata.names())).toBeUndefined();
});
