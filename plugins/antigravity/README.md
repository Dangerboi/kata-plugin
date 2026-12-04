# kata-antigravity

A native Antigravity CLI plugin. It mirrors the `task.md` artifact into Kata issues, injects the current plan at model invocations, tracks `invoke_subagent` children, protects Kata refs in repository writes, and refuses `[x]` until the issue reports `closed`.

The hook requires Node 22.6 or newer for `--experimental-strip-types`. Install with `agy plugin install plugins/antigravity`, then run `kata agent-hook install antigravity` for the contract and attention hook. The plugin stores per-conversation state in `PLUGIN_DATA`.
