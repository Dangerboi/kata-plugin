import { afterAll, beforeAll, beforeEach } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { EVIDENCE, fakeHost, type FakeHostOptions, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import piKata from "../../plugins/pi/src/kata";

const nativeKey = Symbol.for("kata.pi.native.v1");
const globalRegistry = globalThis as any;

/** What `host` takes: the fake host's own options (Kata answers, session entries, exec) and what the pi context and api offer. */
export interface PiHostOptions extends Partial<Pick<FakeHostOptions, "sid" | "cwd" | "header" | "entries" | "before" | "exec" | "agentsview">> {
  /** The environment of every Kata call the host makes. */
  env?: NodeJS.ProcessEnv;
  /** The api also carries omp's `zod`, as when pi runs inside omp. */
  omp?: boolean;
  /** `pi.getAllTools()`; omitted: the host has none. */
  tools?: { name: string; parameters?: unknown }[];
  /** A pi that has the active-tools API, starting with these. */
  activeTools?: string[];
  hasUI?: boolean;
  mode?: string;
  model?: any;
  modelRegistry?: any;
  sessionName?: string;
  thinking?: any;
  /** Which adapter registers first when Kata's native pi adapter is loaded too. */
  nativeOrder?: "native-first" | "plugin-first";
}

/**
 * The pi adapter against a real Kata: a scratch workspace with Kata's native pi adapter installed, its own store and
 * daemon, and a fake pi host per call. Call it once at the top of a test file; it registers that file's hooks, so every
 * file gets its own store.
 */
export function piFixture(options: { adopt?: boolean } = {}) {
  const store = realKata({ prefix: "pi", author: "pi-builder", project: "pitest", adopt: options.adopt, process: { KATA_PI_EXECUTABLE: process.env.KATA_TEST_EXECUTABLE! } });
  const { binary, scratch, cwd, run } = store;
  const outside = path.join(scratch, "outside");
  mkdirSync(outside);
  const previousRegistry = globalRegistry[nativeKey];
  async function host(options: PiHostOptions = {}) {
    const sid = options.sid || `pi-${unique()}`;
    const app = fakeHost({ run: (args, opts) => run(args, opts.cwd, opts.timeout, options.env, opts.input), cwd: options.cwd || cwd, sid, header: options.header, entries: options.entries,
      before: options.before, exec: options.exec, agentsview: options.agentsview });
    const commands = new Map<string, any>(), messages: any[] = [], renderers = new Map<string, any>(), models: any[] = [], thinking: any[] = [];
    // `activeTools`: a pi that has the active-tools API, starting with these; `activeCalls` records each `setActiveTools`.
    let active: string[] = options.activeTools ?? [];
    const activeCalls: string[][] = [];
    const { ctx } = app;
    Object.assign(ctx, { hasUI: options.hasUI ?? true, mode: options.mode || "tui", model: options.model, modelRegistry: options.modelRegistry });
    const api: any = {
      ...app.api,
      ...(options.omp ? { zod: {} } : {}),
      ...(options.tools ? { getAllTools: () => options.tools } : {}),
      ...(options.activeTools ? { getActiveTools: () => [...active], setActiveTools: (names: string[]) => { active = [...names]; activeCalls.push([...names]); } } : {}),
      getSessionName: () => options.sessionName,
      registerCommand: (name: string, value: any) => commands.set(name, value),
      sendMessage: (...args: any[]) => messages.push(args),
      registerEntryRenderer: (type: string, renderer: any) => renderers.set(type, renderer),
      setModel: async (model: any) => { models.push(model); return true; },
      getThinkingLevel: () => options.thinking,
      setThinkingLevel: (level: any) => thinking.push(level),
    };
    const native = async () => {
      const source = readFileSync(path.join(cwd, ".pi/extensions/kata.js"), "utf8");
      const url = `data:text/javascript;base64,${Buffer.from(source + `\n// test session ${sid}`).toString("base64")}`;
      (await import(url)).default(api);
    };
    if (options.nativeOrder === "native-first") await native();
    const background: Promise<unknown>[] = [];
    await piKata(api, { execKata: app.execKata, track: work => { background.push(work.catch(() => undefined)); } });
    if (options.nativeOrder === "plugin-first") await native();
    return { ctx, sid, tool: app.tool, entries: app.entries, calls: app.calls, notices: app.notices, widgets: app.widgets, handlers: app.handlers,
      messages, renderers, commands, models, thinking, activeCalls, activeTools: () => active, event: app.event, call: (params: any) => app.call(params),
      answered: app.answered,
      /** Settles once the background work the plugin started (the startup notice) has ended. */
      idle: async () => { while (background.length) await Promise.all(background.splice(0)); },
      contextReady: Promise.all([app.answered("agent-contract-hook"), app.answered("inbox")]),
      command: (args: string) => commands.get("todo").handler(args, ctx),
      init: (items = ["Implement pi fixture", "Verify pi fixture"]) => app.init(items),
    };
  }
  // The next host is a pi process the lead spawned: it inherits the lead's marker (the environment's, or `marker`, one
  // saved earlier) under another pid.
  const asChild = (marker = process.env.KATA_PI_PARENT!) => { process.env.KATA_PI_PARENT = JSON.stringify({ ...JSON.parse(marker), pid: process.pid + 1 }); };

  beforeAll(async () => { await store.text(["agent-hook", "install", "pi", "--scope", "project", "--executable", binary]); });
  beforeEach(() => { globalRegistry[nativeKey] = { adapters: new Map() }; });
  afterAll(() => { globalRegistry[nativeKey] = previousRegistry; });

  return {
    ...store, outside, unique, host, asChild, nativeKey, globalRegistry,
    down: daemonUnavailable,
    evidence: EVIDENCE,
    message: MESSAGE,
  };
}
