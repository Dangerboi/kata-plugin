import { hostSettings, settingByName, varsOf, type HostId } from "../../core/settings";

/** The settings of a test core: the registry's reading of `host` over `variables`, the executable through the variable the host reads it by. */
export function testSettings(executable?: string, variables: Record<string, string | undefined> = {}, host: HostId = "omp") {
	const [executableVariable] = varsOf(settingByName("executable")!, host);
	return hostSettings(host, { variable: name => name === executableVariable && executable ? executable : variables[name] });
}

/** A host's settings over `options` and the environment `env`, as the host reads them. */
export const settingsOver = (host: HostId, options: Record<string, unknown> | undefined, env: Record<string, string | undefined> = {}) =>
	hostSettings(host, { options, variable: name => env[name] });
