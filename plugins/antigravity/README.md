# kata-antigravity

A command-hook plugin for the Antigravity CLI (`agy`), built on the shared Kata core. It mirrors the lead's `task.md` checklist into Kata issues once a write of it succeeds, refuses `[x]` until the item's issue is closed with evidence (an item that names a ticket may be ticked while the ticket is open), binds `invoke_subagent` children to the plan items their prompts name, injects the plan, its rules and the inbox at each model invocation, and refuses Kata refs in commits and repository writes.

The `task.md` mirror and `[x]` gate follow `write_file` and `edit_file` only, so shell edits are not mirrored until the next file-tool write.

Requires Kata 0.28.0 or later. Install with `agy plugin install plugins/antigravity`, with Node 22 or later on the `PATH` agy starts its hooks with, and run `kata agent-hook install antigravity` for Kata's contract and session attention. With `KATA_ANTIGRAVITY_CONTRACT=on` in the environment agy starts its hooks with, the plugin injects the contract and starts session attention wherever that hook does not. The plugin keeps its state per root conversation in `PLUGIN_DATA` when set, else `${XDG_STATE_HOME:-~/.local/state}/kata-antigravity`. See [the reference](../../docs/reference/antigravity.md).
