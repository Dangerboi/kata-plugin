import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { kataStore } from "./kata-fixture";

// A real `kata mcp serve` over stdio, standing in for the MCP server a host talks to: its results are Kata's own, so a test feeds a host the
// exact `structuredContent` and error text Kata gives, never a hand-written copy. The server's project and actor are fixed at its start.
type McpResult = { content: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean };

// Every server a test of this process started and has not stopped: `realKata` stops them after its file's last test.
const running = new Set<() => void>();
export function stopMcpServers() { for (const stop of [...running]) stop(); }

/** Starts on first use; `realKata` stops the server after the file's last test, so a file stops nothing by hand (`stop` ends it earlier). */
export function kataMcp(store: Pick<ReturnType<typeof kataStore>, "binary" | "cwd" | "env">) {
  let child: ChildProcessWithoutNullStreams | undefined, buffer = "", sequence = 0;
  const waiting = new Map<number, (message: any) => void>();
  const loaded = new Set<string>();
  const send = (message: object) => child!.stdin.write(`${JSON.stringify(message)}\n`);
  const rpc = (method: string, params: object) => new Promise<any>((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => reject(new Error(`kata mcp serve: no answer to ${method}`)), 15_000);
    waiting.set(id, message => { clearTimeout(timer); resolve(message); });
    send({ jsonrpc: "2.0", id, method, params });
  });
  async function start() {
    if (child) return;
    child = spawn(store.binary, ["mcp", "serve"], { cwd: store.cwd, env: store.env });
    running.add(stop);
    child.stdout.on("data", chunk => {
      buffer += chunk;
      for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (line) { const message = JSON.parse(line); waiting.get(message.id)?.(message); }
      }
    });
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }
  /**
   * The name of the Kata tool for a verb (`claim`, `show`, ...), loading the section that holds it first, as an agent must; undefined when this
   * Kata has no such tool. Kata 0.24 names its tools `kata.<verb>`; later versions `kata_<verb>`, the separator its loaders show.
   */
  async function find(verb: string): Promise<string | undefined> {
    await start();
    const listed = async (): Promise<string[]> => (await rpc("tools/list", {})).result.tools.map((tool: any) => tool.name as string);
    const tools = await listed();
    const sep = tools.some(name => name.startsWith("kata_")) ? "_" : ".", name = `kata${sep}${verb}`;
    if (tools.includes(name)) return name;
    for (const loader of tools.filter(tool => tool.startsWith(`kata${sep}load_`) && !loaded.has(tool))) {
      loaded.add(loader);
      await rpc("tools/call", { name: loader, arguments: {} });
      if ((await listed()).includes(name)) return name;
    }
    return undefined;
  }
  async function call(verb: string, args: object): Promise<McpResult> {
    const name = await find(verb) ?? `kata.${verb}`;
    const answer = await rpc("tools/call", { name, arguments: args });
    if (answer.error) throw new Error(`${name}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  }
  function stop() { child?.kill(); child = undefined; running.delete(stop); }
  return { call, has: async (verb: string) => (await find(verb)) !== undefined, stop };
}
