/// <reference types="bun" />
// The `omp.settings` block of plugins/oh-my-pi/package.json, which omp reads to offer the plugin's stored options. Names, variables, types, defaults and enum values
// come from the settings registry (core/settings.ts); only the descriptions are written here. `bun run build:plugins` writes the block, `bun run check:plugins` fails when it is stale.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultOf, settingsOf, varsOf } from "../core/settings.ts";

const root = path.resolve(import.meta.dirname, "..");
const file = path.join(root, "plugins/oh-my-pi/package.json");
const check = process.argv.includes("--check");

const DESCRIPTIONS: Record<string, string> = {
	defaultProject: "Existing Kata project that collects the plans of folders without a project, labeled with the repo. Empty: the folder's inferred project.",
	liveInbox: "Deliver inbox requests to the main session as they arrive. Off: read the inbox once per turn.",
	delegateEffort: "lo, med or hi gives each task spawn that works a plan item or ticket and sets no effort that effort; it acts only while omp's task.enableEffort setting is on. off (or anything else) leaves effort to omp.",
	sessionInbox: "Give the session its own Kata inbox address when KATA_INBOX_USER is unset.",
	contractSource: "A file whose text replaces the Kata contract the plugin injects. A relative path is read from the session folder and must stay inside it. Empty: Kata's built-in contract.",
	refGuard: "block refuses a write, edit or git commit that puts a Kata ref the session works into the repository; off lets it through.",
};

// A switch that also accepts words besides on/off (refGuard's `block`) is an enum of those words and `off`, whose default is the first word.
const entryOf = (setting: ReturnType<typeof settingsOf>[number]) => {
	const description = DESCRIPTIONS[setting.hosts.omp!.option!];
	if (!description) throw new Error(`scripts/omp-settings.ts has no description for omp's option ${setting.hosts.omp!.option}.`);
	const env = varsOf(setting, "omp")[0];
	const fallback = defaultOf(setting, "omp");
	if (setting.kind === "switch" && setting.accepts?.length) return { type: "enum", default: fallback ? setting.accepts[0] : "off", description, env, values: [...setting.accepts, "off"] };
	return { type: setting.kind === "switch" ? "boolean" : "string", default: fallback, description, env };
};

const text = readFileSync(file, "utf8");
const manifest = JSON.parse(text);
manifest.omp.settings = Object.fromEntries(settingsOf("omp").filter(setting => setting.hosts.omp?.option).map(setting => [setting.hosts.omp!.option!, entryOf(setting)]));
const wanted = `${JSON.stringify(manifest, null, 2)}\n`;

if (check) {
	if (text !== wanted) throw new Error("plugins/oh-my-pi/package.json omp.settings is stale; run bun run build:plugins.");
	console.log("omp's settings block matches the registry.");
} else {
	if (text !== wanted) writeFileSync(file, wanted);
	console.log("Wrote omp's settings block from the registry.");
}
