import { expect, test } from "bun:test";
import { PROJECT } from "./claude-fixture";
import { eventually, EVIDENCE, holdKata, MESSAGE } from "../support/kata-fixture";
import { workflowKata, spawnOf, ran, view, refOfPrompt, sharedItem, toldOver } from "./claude-workflow-host";

// What happens to a held close of a Workflow item, against a real Kata: the lead's ops, another agent, a hand back, a restart, a stuck child.
const { host, show, text, commentsOf, issue, started, closeDone, agentClose, labelsOf, handedBack, landed, finishAndHandBack } = workflowKata();

test("a parked item whose PR merged while its children are open is held, and the lead is told it waits on them", async () => {
	const PR = "https://github.com/o/r/pull/9";
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const holder = await spawnOf(first, "wf_pk", 1, "Implement parser module", "wf-pk1");
	const second = await spawnOf(first, "wf_pk", 2, "Implement parser module", "wf-pk2");
	const item = refOfPrompt(holder.prompt), child = refOfPrompt(second.prompt);
	await ran(first, "wf-pk2");
	await ran(first, "wf-pk1");
	await handedBack(item);
	expect((await first.todo({ op: "block", task: "Implement parser module", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	await first.end("clear");
	const gh = { exitCode: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false };
	const again = host({ store, session: first.state.session, before: async (argv: string[]) => argv[0] === "gh" ? gh : undefined });
	await again.start();
	// The line is told once: keep what each result says until it comes.
	let told = "";
	await eventually(async () => { told += await view(again); return told.includes("closing"); }, true);
	expect(told).toContain("is held until its child issues of Workflow agents close");
	expect(told).not.toContain("delayed by Kata's close limit");
	expect((await show(item)).issue.status).toBe("open");
	// While the close is held the item stays visibly parked.
	expect((await show(item)).issue.metadata["work.attention"]).toBe("needs-human");
	await closeDone(child);
	await again.todo({ op: "view" });
	await again.idle();
	expect((await show(item)).issue.status).toBe("closed");
	// The held close clears the park's attention first: the issue is never closed with `needs-human` on it.
	expect((await show(item)).issue.metadata["work.attention"]).toBe("ok");
	expect((await show(item)).issue.metadata["work.attention_msg"]).toBeUndefined();
});

test("a held done survives the lead's start of another item", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_s", 1, "Implement parser module", "wf-s1");
	const second = await spawnOf(h, "wf_s", 2, "Implement parser module", "wf-s2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-s2");
	await ran(h, "wf-s1");
	await handedBack(item);
	expect((await h.todo({ op: "start", task: "Implement parser module" })).isError).toBeUndefined();
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	expect((await h.todo({ op: "start", task: "Document the parser output" })).isError).toBeUndefined();
	// Another writer's attention on an item that was never parked is not the plugin's to clear when the held close lands.
	await text(["meta", "set", item, "work.attention", "stuck"]);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.metadata["work.attention"]).toBe("stuck");
});

test("a close the agent held survives the plugin's own auto-start of the item after the agent's hand back", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_as");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	expect((await h.todo({ op: "done", task: "Document the parser output", message: MESSAGE, evidence: EVIDENCE })).isError).toBeUndefined();
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a held close is dropped, and the lead told once, when another agent took the item up", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_tk");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	const third = await spawnOf(h, "wf_tk3", 1, "Implement parser module", "wf_tk3-1");
	expect(refOfPrompt(third.prompt)).toBe(item);
	await h.agentCall("wf_tk3-1", "Read");
	await h.agentTurn("wf_tk3-1", "Took it over.");
	await h.idle();
	expect((await labelsOf(item)).includes("needs-review")).toBe(true);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("another agent took the item up");
	expect((await show(item)).issue.status).toBe("open");
});

test("a held close of a ticket item's agent is dropped when the lead blocks the item", async () => {
	const ticket = await issue("Parser ticket");
	const ref = `${PROJECT}#${ticket}`;
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: [`${ref}: build the parser`] });
	const first = await spawnOf(h, "wf_tb", 1, `${ref}: build the parser`, "wf-tb-1");
	const second = await spawnOf(h, "wf_tb", 2, `${ref}: build the parser`, "wf-tb-2");
	const child = refOfPrompt(second.prompt);
	await ran(h, "wf-tb-2");
	await h.agentCall("wf-tb-1", "Read");
	await agentClose(h, "wf-tb-1", refOfPrompt(first.prompt), "Parser written by the first agent.");
	await finishAndHandBack(h, "wf-tb-1", ticket);
	const blocked = await h.todo({ op: "block", task: `${ref}: build the parser`, reason: "waiting on the review" });
	expect(blocked.isError).toBeUndefined();
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(ticket)).issue.status).toBe("open");
});

test("a drop of an item whose children are open is refused naming them, and the held done it carries stays until the lead blocks the item", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_dr");
	await h.agentTurn(holder, "Finished the parser.");
	await handedBack(item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	const dropped = await h.todo({ op: "drop", task: "Implement parser module" });
	expect(dropped.isError).toBe(true);
	expect(String(dropped.result)).toContain(child);
	expect(String(dropped.result)).toContain("block the item");
	expect((await show(item)).issue.status).toBe("open");
	const blocked = await h.todo({ op: "block", task: "Implement parser module", reason: "waiting" });
	expect(blocked.isError).toBeUndefined();
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(item)).issue.status).toBe("open");
});

test("the lead's block, unblock and start of an item that carries a held done, before any drain, leaves the done dropped", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_bs");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBeUndefined();
	expect((await h.todo({ op: "unblock", task: "Implement parser module" })).isError).toBeUndefined();
	expect((await h.todo({ op: "start", task: "Implement parser module" })).isError).toBeUndefined();
	await closeDone(child);
	await view(h);
	await view(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("another agent's exit on an item the lead's held done stands on is an exit like any other: flagged for review, and the hold was dropped when it took the item", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_lx");
	await finishAndHandBack(h, holder, item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	const third = await spawnOf(h, "wf_lx3", 1, "Implement parser module", "wf_lx3-1");
	expect(refOfPrompt(third.prompt)).toBe(item);
	await h.agentCall("wf_lx3-1", "Read");
	await h.agentTurn("wf_lx3-1", "Took it over.");
	await h.idle();
	expect((await labelsOf(item)).includes("needs-review")).toBe(true);
	await closeDone(child);
	expect((await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`))).toHaveLength(1);
	expect((await show(item)).issue.status).toBe("open");
});

test("a lead's block Kata refuses while the holder runs keeps the holder's held close: its exit stays quiet and the close lands", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_rb");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBe(true);
	await finishAndHandBack(h, holder, item);
	expect((await show(item)).issue.metadata["work.attention"]).not.toBe("needs-human");
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a hand back that wrote nothing (the teammate was no longer the agent's) leaves the hold on the item as it was held: the drain drops it for the teammate, not for a status the hand back never wrote", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_nw");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await text(["meta", "set", item, "teammate", "someone-else"]);
	await h.agentTurn(holder, "Finished the parser.");
	await handedBack(item);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("its teammate changed in Kata");
	expect((await show(item)).issue.status).toBe("open");
});

test("a held close whose item also has an open child no agent of the run closes is dropped at the drain: the item is flagged for review with a note naming both, and the lead is told once", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_oc");
	const own = await issue("The ticket's own sub-issue", { parent: item });
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain(own);
	expect(told[0]!.startsWith("Kata: ")).toBe(true);
	await h.idle();
	expect((await labelsOf(item)).includes("needs-review")).toBe(true);
	const notes = (await commentsOf(item)).filter(body => body.includes(`close held for ${item} was dropped`));
	expect(notes).toHaveLength(1);
	expect(notes[0]).toContain(own);
	await closeDone(own);
	await toldOver(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("an agent's close is held while a child issue for a sharing agent is still being made", async () => {
	let armed = false;
	const gate = holdKata(args => armed && args.includes("create") && args.includes("--parent"));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const first = await spawnOf(h, "wf_mk", 1, "Implement parser module", "wf_mk-1");
	const item = refOfPrompt(first.prompt);
	await h.agentCall("wf_mk-1", "Read");
	armed = true;
	const second = spawnOf(h, "wf_mk", 2, "Implement parser module", "wf_mk-2");
	await gate.entered;
	expect((await agentClose(h, "wf_mk-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	armed = false;
	gate.release();
	const child = refOfPrompt((await second).prompt);
	await ran(h, "wf_mk-2");
	await finishAndHandBack(h, "wf_mk-1", item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a hold survives a restart while its run's child agent is still unfinished: the drain before the records come back does not drop it", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const holder = await spawnOf(first, "wf_rr", 1, "Implement parser module", "wf_rr-1");
	const second = await spawnOf(first, "wf_rr", 2, "Implement parser module", "wf_rr-2");
	const item = refOfPrompt(holder.prompt), child = refOfPrompt(second.prompt);
	await first.agentCall("wf_rr-2", "Read");
	await first.agentCall("wf_rr-1", "Read");
	expect((await agentClose(first, "wf_rr-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(first, "wf_rr-1", item);
	await first.end();
	const again = host({ store, session: first.state.session });
	await again.start();
	await again.todo({ op: "view" });
	expect(await toldOver(again)).not.toContain("was dropped");
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(again, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a second drop of a stuck hold on one item is told again", async () => {
	const h = await started();
	for (const [run, own] of [["wf_s1", "first own"], ["wf_s2", "second own"]] as const) {
		const { holder, item, child } = await sharedItem(h, run);
		const sub = await issue(`The ${own} sub-issue`, { parent: item });
		expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
		await finishAndHandBack(h, holder, item);
		await closeDone(child);
		const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
		expect(told).toHaveLength(1);
		expect(told[0]).toContain(sub);
		await closeDone(sub);
		await h.todo({ op: "view" });
	}
});
