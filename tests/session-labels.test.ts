import { expect, test } from "bun:test";
import { archiveIdFor, labelArgs, shouldLabel } from "../plugins/claude-code/core/agentsview";

test("AgentsView archive IDs preserve host namespaces", () => {
	 expect(archiveIdFor("claude", "id")).toBe("id");
	 expect(archiveIdFor("codex", "id")).toBe("codex:id");
	 expect(archiveIdFor("pi", "id")).toBe("pi:id");
	 expect(archiveIdFor("omp", "id")).toBe("omp:id");
	 expect(archiveIdFor("opencode", "id")).toBe("opencode:id");
});

test("AgentsView labels use the Kata session label", () => {
	 expect(labelArgs("claude-session", "kata=kata-plugin#174")).toEqual(["session", "label", "claude-session", "kata=kata-plugin#174"]);
});

test("AgentsView labels have an explicit off switch", () => {
	 expect(shouldLabel(name => name === "KATA_AGENTSVIEW_LABELS" ? "off" : "1")).toBe(false);
	 expect(shouldLabel(name => name === "KATA_AGENTSVIEW" ? "0" : undefined)).toBe(false);
	 expect(shouldLabel(() => undefined)).toBe(true);
});
