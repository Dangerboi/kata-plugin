import { expect, test } from "bun:test";
import { realKata } from "./kata-fixture";
import { ompHost } from "./omp-host";

const { cwd, run } = realKata({ prefix: "omp-delegate-shell", author: "actor-a", project: "ompshell" });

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
