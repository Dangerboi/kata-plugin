import { expect, test } from "bun:test";
import { antigravityHost, shell, writeTask } from "./antigravity-host";

const { conversation, written, wrapKata, withKata } = antigravityHost();

test("a shell command that names no Kata costs its hooks no Kata call", async () => {
  const kw = wrapKata("call-counts");
  await withKata(kw.path, async () => {
    const lead = conversation();
    await lead.event("SessionStart");
    const content = "- [ ] Count files\n";
    await written(lead, writeTask(lead, content), content, "Created file.");
    kw.forgetCalls();
    const call = shell(lead, "ls");
    await call.pre();
    await call.post("Command exited with code 0.\n\nCommand output:\na\n");
    expect(kw.kataCalls().filter(argv => !argv.startsWith("events "))).toEqual([]);
  });
});
