import { expect, test } from "bun:test";
import { DESCRIPTION, RULES, TODO_PARAMS } from "../core/kata-core";
import { v2Fixture } from "./v2-fixture";
import { openCodeKata } from "./opencode-fixture";

const { host } = v2Fixture();
const PR_URL = "kata meta set <ref> work.pr_url <url>";
const MERGED = "pr:<url> (a merged PR only)";

test("a host with a todo tool says pr: is for a merged PR and tells the agent to record an open one in work.pr_url", () => {
	expect(DESCRIPTION).toContain(MERGED);
	expect(DESCRIPTION).toContain(PR_URL);
	expect(TODO_PARAMS.evidence).toContain(MERGED);
	expect(TODO_PARAMS.evidence).toContain(PR_URL);
	// The bookkeeping ban no longer reads as forbidding that write.
	expect(RULES.bookkeeping("a plan item")).toContain(PR_URL);
});

test("omp's system prompt carries the merged-only rule and the work.pr_url instruction", async () => {
	const app = host(); await app.event("session_start"); await app.contractReady;
	await app.init(["Open a PR"]);
	const prompt = (await app.event("before_agent_start", { systemPrompt: ["base"] })).systemPrompt.join("\n");
	expect(prompt).toContain("A PR that is not merged yet is not evidence");
	expect(prompt).toContain(PR_URL);
});

const { startHost } = openCodeKata("opencode");

test("OpenCode's todowrite description and evidence field carry the same rule", async () => {
	const host = await startHost();
	const tool = host.tool("todowrite");
	expect(tool.description).toContain(MERGED);
	expect(tool.description).toContain(PR_URL);
	expect(tool.input.properties.todos.items.properties.evidence.description).toContain(PR_URL);
});
