import { createHeldCloses } from "../../core/held-close";
import { sessionParentKeys } from "../../core/model";
import { createSettlement } from "../../core/settlement";
import { realKata } from "../support/kata-fixture";

const PARENT = sessionParentKeys("omp");
type Deps = Parameters<typeof createSettlement>[0];

/**
 * The settlement over real Kata in a throwaway store of its own, for the files that drive `createSettlement` directly.
 * Call it once at the top of a test file; every dependency not named in `settlementOver`'s parts is an inert default.
 */
export function settlementStore(prefix: string, project: string) {
  const store = realKata({ prefix, author: "actor-a", project });
  const withJson = (args: string[]) => args.includes("--json") ? args : [...args, "--json"];
  const kata = (args: string[]) => store.kata(withJson(args));
  const runKata = async (args: string[]) => {
    const r = await store.run(withJson(args));
    if (r.code) throw new Error(r.stderr);
    return r.stdout;
  };
  // An automatic parent carries the markers of the session that made it.
  const markAuto = async (ref: string, session: string) => {
    await kata(["meta", "set", ref, PARENT.auto, "true", "--json-value"]);
    await kata(["meta", "set", ref, PARENT.session, JSON.stringify(session), "--json-value"]);
  };
  const heldCloses = () => createHeldCloses({ namespace: "omp", agentHolds: () => false, flag: async () => {}, tell: () => {} });
  function settlementOver(parts: Partial<Omit<Deps, "kata">> & { runKata?: (args: string[]) => Promise<string> } = {}) {
    const { runKata: through = runKata, ...rest } = parts;
    return createSettlement({
      namespace: "omp", held: heldCloses(),
      kata: { run: (_job, args) => through(args), show: async (_job, ref) => JSON.parse(await through(["show", ref])), projects: async () => [], fresh: job => job },
      owned: async (_job, ref) => (await store.show(ref)).issue,
      releaseToClose: async (_job, _ref, _cwd, shown) => shown,
      work: async (_job, ref, key, value) => {
        await runKata(value === undefined ? ["meta", "unset", ref, key] : ["meta", "set", ref, key, JSON.stringify(value), "--json-value"]);
        return (await store.show(ref)).issue;
      },
      clock: () => 0, timer: () => () => {}, due: () => {}, delegatesRunning: () => false, itemsOpen: () => false,
      performTask: async () => {}, performTicket: async () => {}, performHeld: async () => {}, session: () => "settle-session", dropped: () => {}, ticketDropped: async () => {}, flag: async () => {}, debug: () => {}, reserved: () => false,
      ...rest,
    });
  }
  return { store, kata, runKata, markAuto, heldCloses, settlementOver };
}
