// The command omp's prompt gives the agent to record an open PR (omp has no `block`); the wording tests assert it verbatim.
export const PR_URL = "kata meta set <ref> work.pr_url <url>";
// What every host with a `block` tells its agent instead: cite the PR in the block's evidence, and the plugin records it.
export const PR_BLOCK = 'with `evidence: ["pr:<url>"]` (one entry per PR); the plugin records it';
