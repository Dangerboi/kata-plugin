# kata-antigravity

A native Antigravity CLI plugin. It mirrors the `task.md` artifact into Kata issues, injects the current plan at model invocations, tracks `invoke_subagent` children, protects Kata refs in repository writes, and refuses `[x]` until the issue is closed with evidence. Wontfix, duplicate and superseded closes do not satisfy that requirement.

The hook requires Antigravity 1.5.23 or newer and Node 22.6 or newer. Install with `agy plugin install plugins/antigravity`, then run `kata agent-hook install antigravity` for the contract and attention hook. The plugin stores per-conversation state in `PLUGIN_DATA`. Child assignments release on a child `Stop` or a `send_message` addressed to the lead/root; an invoke result without a child conversation id is treated as untracked so the lead can retry immediately.
