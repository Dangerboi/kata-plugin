import { CORE_ENV, KATA_STORE_ENV, TRANSCRIPT_ENV } from "../core/platform";
import { HOSTS, INTERNAL_ENV, SETTINGS, varsOf } from "../core/settings";

// Every variable Kata routes by or the plugins read. The test runner, each test fixture and the smoke runners drop them from
// what they inherit: a developer's own settings, or the ones a plugin exports into the session running the smoke, must not change
// what a run sees. The plugins' variables are the core's registry (every host's variables of every setting, the core's own and the
// transcript pair) and the variables a plugin sets for its own children, plus the ones Kata itself routes by (`KATA_STORE_ENV`, which
// the plugins only pass on, and the session id). `KATA_HOME` is each run's own, so it stays.
export const SCRUBBED_ENV: readonly string[] = [...new Set([
	...KATA_STORE_ENV.filter(name => name !== "KATA_HOME"),
	"KATA_SESSION_ID",
	...CORE_ENV.filter(name => name !== "USER" && name !== "KATA_HOME"),
	...TRANSCRIPT_ENV,
	...INTERNAL_ENV,
	// omp-supervisor sets it in a session on another host, where the omp plugin then refuses to write to Kata.
	"OMP_SUPERVISOR_REMOTE",
	...SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : [])),
])];
