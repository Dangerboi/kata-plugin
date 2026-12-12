import { hostSettings, type HostId } from "../../core/settings";

/** The settings of a test core: the registry's reading of `host` over `variables`, the executable through the variable the host reads it by. */
export function testSettings(executable?: string, variables: Record<string, string | undefined> = {}, host: HostId = "omp") {
	return hostSettings(host, { variable: name => name === "KATA_OMP_EXECUTABLE" && executable ? executable : variables[name] });
}
