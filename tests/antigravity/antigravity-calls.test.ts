import { expect, test } from "bun:test";
import { antigravityHost, created, shell, writeTask } from "./antigravity-host";
import { notifyHas } from "../support/kata-fixture";

// How many Kata calls each hook event makes.

const { kata, run: runKata, cwd, ticketRef, conversation, written, parentOf, wrapKata, withKata } = antigravityHost();

test("each Antigravity event makes only the Kata calls it needs", async () => {
  const kw = wrapKata("call-counts");
  // The verdict poll a delegate's start arms runs beside the event and is not counted,
  // nor a `notify` flag Kata 0.24.0 refuses: the call is made again without it.
  const refused = await notifyHas({ run: runKata, cwd }, "--if-from") ? undefined : /^notify .*--(?:if-from|no-replace)\b/;
  const calls = async (run: () => Promise<unknown>) => { kw.forgetCalls(); await run(); return kw.kataCalls().filter(argv => !argv.startsWith("events ") && !refused?.test(argv)).length; };
  await withKata(kw.path, async () => {
    const lead = conversation();
    await lead.event("SessionStart");
    const content = "- [ ] Count files\n- [ ] List files\n";
    await written(lead, writeTask(lead, content), content, "Created file.");
    const out = (text = "") => `Command exited with code 0.\n\nCommand output:\n${text}\n`;
    const bash = async (command: string, result: string) => {
      const call = shell(lead, command);
      return [await calls(() => call.pre()), await calls(() => call.post(result))];
    };
    expect(await bash("ls", out("a"))).toEqual([0, 0]);
    expect(await bash(`kata show ${await parentOf(lead.id)}`, out())).toEqual([2, 2]);
    const third = await ticketRef("Third");
    await kata(["claim", third, "--json"]);
    expect(await bash(`kata claim ${third}`, out(`OK claim ${third}`))).toEqual([2, 4]);
    const spawn = lead.tool("invoke_subagent", { Prompt: 'Plan item "Count files": run ls.', Role: "Counter", TypeName: "self" });
    const child = conversation(lead.id);
    expect(await calls(() => spawn.pre())).toBe(3);
    expect(await calls(() => spawn.post(created(child.id)))).toBe(11);
    expect(await calls(() => shell(child, "ls").pre())).toBe(0);
    expect(await calls(() => child.event("Stop", { fullyIdle: true, continuationActive: false }))).toBe(14);
  });
}, 60_000);
