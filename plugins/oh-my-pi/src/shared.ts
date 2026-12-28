// State kept once per thread, for every copy of the plugin's modules on it. omp's /reload evaluates the extension's modules again for the main session, while the running
// subagents keep the instances of the earlier ones.
// The version goes up when a shape these copies exchange changes: a delegate record (core/delegate-record.ts), the attention session handed over (KeptAttention, core/attention.ts), the claim ledger (SavedClaims, core/claim-ledger.ts),
// where a session stands between two instances (SessionState and HandOver, kata.ts), the calls a lead's delegates take (DelegateEvents) or a message between threads (Wire, both worker-bus.ts).
// Copies of different versions share nothing, so a /reload that upgrades across one is to the running subagents what it was before reloads were handed over.
export const STATE_VERSION = 2;
export const shared = <T>(name: string, make: () => T): T => (globalThis as any)[Symbol.for(`kata-omp:${name}:${STATE_VERSION}`)] ??= make();
