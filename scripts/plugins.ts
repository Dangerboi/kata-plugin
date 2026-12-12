// The plugins the repository ships, by the core's host id (core/settings.ts `HOSTS`). Every script that walks the plugins reads this
// table, so a new host is one entry here and one in the core's tables. Keep it erasable: scripts/vendor-core.ts runs it with plain `node`.
import type { HostId } from "../core/settings.ts";

export interface Plugin {
	// plugins/<folder>, and the page docs/reference/<folder>.md.
	folder: string;
	// The file in the folder whose `version` the plugin ships: the version the plugin reports (the build writes core/version.ts from it) and its changelog's newest heading.
	manifest: string;
	// The prefix of its npm release tag (`<npm>-v<version>`); absent: it publishes nothing to npm.
	npm?: string;
	// The one file it ships bundled: the entry in its folder and the committed bundle (scripts/bundle.ts).
	bundle?: { entry: string; out: string };
}

export const PLUGINS: Record<HostId, Plugin> = {
	claude: { folder: "claude-code", manifest: ".claude-plugin/plugin.json" },
	omp: { folder: "oh-my-pi", manifest: "package.json", npm: "omp" },
	opencode: { folder: "opencode", manifest: "package.json", npm: "opencode" },
	pi: { folder: "pi", manifest: "package.json", npm: "pi" },
	dsh: { folder: "dsh", manifest: "package.json", npm: "dsh" },
	codex: { folder: "codex", manifest: ".codex-plugin/plugin.json" },
	antigravity: { folder: "antigravity", manifest: "package.json", bundle: { entry: "src/hook.ts", out: "hook.mjs" } },
	hermes: { folder: "hermes", manifest: "package.json", bundle: { entry: "src/main.ts", out: "sidecar.mjs" } },
};
export const HOST_IDS = Object.keys(PLUGINS) as HostId[];
