// State kept once per thread, for every copy of the plugin's modules on it. omp's /reload evaluates the extension's modules again for the main session, while the running
// subagents keep the instances of the earlier ones. The number goes up when the shape of a state changes, so two plugin versions never share one.
export const shared = <T>(name: string, make: () => T): T => (globalThis as any)[Symbol.for(`kata-omp:${name}:1`)] ??= make();
