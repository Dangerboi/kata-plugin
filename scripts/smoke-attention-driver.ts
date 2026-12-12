// The bash command the scripted lead of smoke-omp-attention.ts runs inside the host (`bun scripts/smoke-attention-driver.ts`):
// checks that a child `pi` the lead starts leaves the lead's attention marks alone and tracks its own issue, then appends one row to the file `ATTENTION_ENV.results` names.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { ATTENTION_ENV, ATTENTION_MODEL_ID, PI_FLAGS } from "./smoke-attention-provider";

const env = process.env;
const show = (ref: string) => {
	const r = spawnSync("kata", ["show", ref, "--json"], { encoding: "utf8", timeout: 15000 });
	if (r.status !== 0) throw Error(r.stderr);
	return JSON.parse(r.stdout).issue.metadata;
};
const ref = env.KATA_REF!, before = show(ref), marker = env.KATA_ATTENTION_HOST;
if (!marker || before["work.attention"] !== "ok" || !before["work.attention_session"]) throw Error("lead baseline missing " + JSON.stringify({ marker, before }));
const child = (childRef: string) => {
	const r = spawnSync(env[ATTENTION_ENV.pi]!, [...PI_FLAGS, "-e", env[ATTENTION_ENV.native]!, "-e", env[ATTENTION_ENV.providerFile]!, "--model", ATTENTION_MODEL_ID, "--mode", "json", "-p", "child"], {
		encoding: "utf8", timeout: 45000, env: { ...env, KATA_REF: childRef, [ATTENTION_ENV.child]: "1", PI_CODING_AGENT_DIR: env[ATTENTION_ENV.childAgent] },
	});
	if (r.status !== 0) throw Error(r.stderr + "\n" + r.stdout);
};
const unchanged = (key: string, later: Record<string, unknown>) => JSON.stringify(before[key]) === JSON.stringify(later[key]);
child(ref);
const after = show(ref);
for (const key of ["work.attention", "work.attention_session"]) if (!unchanged(key, after)) throw Error(key + " changed " + JSON.stringify({ before, after }));
child(env[ATTENTION_ENV.otherRef]!);
const other = show(env[ATTENTION_ENV.otherRef]!), final = show(ref);
if (other["work.attention"] !== "needs-human" || !other["work.attention_session"]) throw Error("different-ref child did not track its own issue " + JSON.stringify(other));
for (const key of ["work.attention", "work.attention_session"]) if (!unchanged(key, final)) throw Error("different-ref child changed lead " + key);
appendFileSync(env[ATTENTION_ENV.results]!, JSON.stringify({ host: env[ATTENTION_ENV.host], marker, before, after, other, final }) + "\n");
