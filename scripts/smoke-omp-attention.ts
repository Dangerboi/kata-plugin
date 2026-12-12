// Actual bash-tool inheritance proof, with a credential-free provider and synthetic homes.
// OMP_BIN=/path/to/omp PI_BIN=/path/to/pi bun run smoke:omp-attention
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { waitFor } from "./smoke-checks";
import { cleanEnv, FOREIGN_AGENT_ENV, kataProject, ompArgs, ROOT as repo, runSmoke, sandbox, scratchRoot } from "./smoke-lib";
import { linesIn } from "./smoke-records";
import { ATTENTION_ENV, ATTENTION_MODEL_ID, PI_FLAGS } from "./smoke-attention-provider";

const scratch = scratchRoot("omp-attention-");
const pi = process.env.PI_BIN || path.join(repo, "node_modules/.bin/pi"), omp = process.env.OMP_BIN || "omp";

await runSmoke(async () => {
  const box = sandbox(scratch, { env: cleanEnv(FOREIGN_AGENT_ENV), isolatedHome: true, closeTranscript: false, extra: { KATA_AUTHOR: "probe", PI_CODING_AGENT_DIR: path.join(scratch, "agent") } });
  mkdirSync(box.env.PI_CODING_AGENT_DIR!);
  const project = kataProject(box.env, box.work, "session-probe"), kata = project.kata;
  const run = (file: string, args: string[], extra = {}) => {
    const r = spawnSync(file, args, { env: { ...box.env, ...extra }, cwd: box.work, encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) throw new Error(`${file} ${args}: ${r.status}: ${r.stderr}\n${r.stdout}`);
    return r.stdout;
  };
  project.init();
  kata(["agent-hook", "install", "pi", "--scope", "project", "--executable", "kata"]);
  const native = path.join(box.work, ".pi/extensions/kata.js"), provider = path.join(scratch, "provider.ts"), results = path.join(scratch, "results.jsonl");
  // Import the maintained stream by file: Pi's extension loader cannot require its import-only package export.
  const streamModule = path.join(path.dirname(realpathSync(path.join(repo, "node_modules/@earendil-works/pi-coding-agent"))), "pi-ai/dist/utils/event-stream.js");
  writeFileSync(provider, `import {attentionProvider} from ${JSON.stringify(path.join(repo, "scripts/smoke-attention-provider.ts"))};
import {AssistantMessageEventStream} from ${JSON.stringify(streamModule)};
export default function(api){attentionProvider(api,AssistantMessageEventStream);}`);
  const probe = {
    [ATTENTION_ENV.driver]: path.join(repo, "scripts/smoke-attention-driver.ts"), [ATTENTION_ENV.pi]: pi, [ATTENTION_ENV.native]: native, [ATTENTION_ENV.providerFile]: provider,
    [ATTENTION_ENV.results]: results, [ATTENTION_ENV.childAgent]: path.join(scratch, "child-agent"),
  };
  for (const host of ["pi", "omp"]) {
    const refs = ["lead", "other"].map(role => `session-probe#${project.create(`${host} ${role}`)}`);
    for (const ref of refs) kata(["claim", ref]);
    const args = host === "pi" ? [...PI_FLAGS, "-e", native, "-e", path.join(repo, "plugins/pi/src/kata.ts")] : ompArgs([path.join(repo, "plugins/oh-my-pi/src/kata.ts")]);
    args.push("-e", provider, "--model", ATTENTION_MODEL_ID, "--mode", "json", "-p", "lead");
    console.log(run(host === "pi" ? pi : omp, args, { ...probe, KATA_REF: refs[0], [ATTENTION_ENV.otherRef]: refs[1], [ATTENTION_ENV.host]: host, PI_CODING_AGENT_DIR: path.join(scratch, host + "-agent") }));
    if (host === "omp") {
      // The driver appends its row only after the live lead survived both child checks, so a child's end cannot pass for the lead's.
      if (linesIn<{ host: string }>(results).at(-1)?.host !== "omp") throw new Error("OMP live lead and child proof did not complete before shutdown check");
      const ended = (m: Record<string, unknown>) => m["work.attention"] === "needs-human" && String(m["work.attention_session"] ?? "").startsWith("ended:") && m["work.attention_msg"] === "session ended without hand-off";
      let metadata: Record<string, unknown> = {};
      if (!await waitFor(() => ended(metadata = JSON.parse(kata(["show", refs[0], "--json"])).issue.metadata ?? {}), 20_000)) throw new Error("OMP lead attention did not end after exit: " + JSON.stringify(metadata));
      console.log("OMP lead attention ended after exit");
    }
  }
  const rows = linesIn<{ host: string }>(results);
  if (rows.length !== 2 || rows[0].host !== "pi" || rows[1].host !== "omp") throw new Error("Both hosts must execute their bash proof");
  console.log("ATTENTION_RESULTS " + JSON.stringify(rows));
});
