import { CORE_ENV, TRANSCRIPT_ENV } from "../core/platform";
import { HOSTS, INTERNAL_ENV, SETTINGS, varsOf } from "../core/settings";

// Every variable Kata routes by or the plugins read. The test runner, each test fixture and the smoke runners drop them from
// what they inherit: a developer's own settings, or the ones a plugin exports into the session running the smoke, must not change
// what a run sees. The plugins' variables are the core's registry (every host's variables of every setting, the core's own and the
// transcript pair) and the variables a plugin sets for its own children; the first four are Kata's, which the plugins only pass on.
const KATA = ["KATA_SERVER", "KATA_DAEMON", "KATA_AUTH_TOKEN", "KATA_SESSION_ID"];
export const SCRUBBED_ENV: readonly string[] = [...new Set([
	...KATA,
	...CORE_ENV.filter(name => name !== "USER" && name !== "KATA_HOME"),
	...TRANSCRIPT_ENV,
	...INTERNAL_ENV,
	...SETTINGS.flatMap(setting => HOSTS.flatMap(host => setting.hosts[host] ? varsOf(setting, host) : [])),
])];
