// Shared by the Hermes payload capture (scripts/hermes-capture.ts) and the Hermes smoke: the pinned Hermes release, a venv
// that holds it, a HERMES_HOME pointed at a scripted provider, and a clean environment to run it in.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { HERMES_VERSION } from "./hermes-version";
import { cleanEnv, runToEnd } from "./smoke-lib";
import { MODEL } from "./smoke-provider";

const TARBALL = `https://codeload.github.com/NousResearch/hermes-agent/tar.gz/v${HERMES_VERSION}`;
// Hermes wants Python >=3.11,<3.15; its uv.lock covers 3.14 only.
const PYTHON = "3.14";

const run = (file: string, args: string[], env?: NodeJS.ProcessEnv, cwd?: string) => {
	const result = spawnSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: env ? { ...process.env, ...env } : undefined, cwd });
	if (result.status !== 0) throw new Error(`${file} ${args.join(" ")} failed: ${result.stderr || result.error?.message}`);
	return result.stdout;
};

/**
 * The `hermes` executable of a venv holding the pinned release; installed the first time, reused after. The release is
 * installed from its tag's source with `uv sync --frozen`: a plain `pip install` of the tarball ignores the `[tool.uv]`
 * overrides its pins need (browser-harness pins a Pillow below the one Hermes pins), and the lock is what the release ships.
 */
export function installHermes(dir = path.join(os.tmpdir(), `kata-hermes-${HERMES_VERSION}`)): string {
	const source = path.join(dir, "src"), venv = path.join(dir, "venv"), hermes = path.join(venv, "bin", "hermes");
	// A source install reports `vunknown` (no git metadata), so a stamp written after the install names the release instead.
	const stamp = path.join(dir, "installed");
	if (existsSync(hermes) && existsSync(stamp) && readFileSync(stamp, "utf8") === HERMES_VERSION) return hermes;
	rmSync(source, { recursive: true, force: true });
	// The download goes to a file first and is retried: codeload fails now and then (5xx, 429), and a piped tar would extract a partial stream.
	// No --retry-delay, so curl backs off exponentially; a 429's Retry-After is honoured within --retry-max-time. A transfer below 1 KiB/s for 30 s is retried;
	// a slow one that still makes progress runs on, bounded by the job's timeout (no --max-time: the 115 MB tarball has no Range support to resume).
	const tarball = path.join(dir, "source.tar.gz");
	mkdirSync(dir, { recursive: true });
	run("curl", ["-fsSL", "--retry", "7", "--retry-all-errors", "--retry-max-time", "600", "--connect-timeout", "30", "--speed-limit", "1024", "--speed-time", "30", "-o", tarball, TARBALL]);
	mkdirSync(source, { recursive: true });
	try {
		run("tar", ["xzf", tarball, "-C", source, "--strip-components", "1"]);
	} catch (error) {
		rmSync(source, { recursive: true, force: true });
		throw error;
	}
	rmSync(tarball, { force: true });
	run("uv", ["sync", "--frozen", "--no-dev", "--python", PYTHON], { UV_PROJECT_ENVIRONMENT: venv }, source);
	writeFileSync(stamp, HERMES_VERSION);
	return hermes;
}

export function hermesHome(dir: string, { providerUrl, plugins, acceptHooks = false, extra = {} }: { providerUrl: string; plugins: string[]; acceptHooks?: boolean; extra?: Record<string, unknown> }): string {
	mkdirSync(dir, { recursive: true });
	const config = {
		model: { provider: "custom", base_url: providerUrl, default: MODEL, api_key: "smoke", api_mode: "chat_completions" },
		plugins: { enabled: plugins },
		hooks_auto_accept: acceptHooks,
		...extra,
	};
	// JSON is YAML: no YAML writer needed.
	writeFileSync(path.join(dir, "config.yaml"), `${JSON.stringify(config, null, 2)}\n`);
	return dir;
}

export const hermesEnv = (home: string, scratchHome: string, env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
	// The supervisor markers too: a gateway that inherits them believes a service started it and never exits when idle.
	...cleanEnv(/^HERMES_|^KATA_|^OPENAI_|^ANTHROPIC_|^OPENROUTER_|^(INVOCATION_ID|JOURNAL_STREAM|XPC_SERVICE_NAME|LAUNCHD_SOCKET|NOTIFY_SOCKET|WATCHDOG_USEC|WATCHDOG_PID)$/),
	HOME: scratchHome,
	HERMES_HOME: home,
	...env,
});

export function runHermes(hermes: string, args: string[], { home, scratchHome, cwd, env, timeout = 180_000 }: { home: string; scratchHome: string; cwd: string; env?: NodeJS.ProcessEnv; timeout?: number }) {
	return runToEnd(hermes, args, { env: hermesEnv(home, scratchHome, env), cwd, timeout });
}

if (import.meta.main) console.log(installHermes());
