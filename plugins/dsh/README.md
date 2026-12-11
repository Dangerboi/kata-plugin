# kata-dsh

[Kata](https://github.com/kenn-io/kata) work tracking for the DeepSeek Harness (dsh). dsh's `todo_write` plans, and the subagents that name their items or a ticket, become Kata issues with attributed ownership and evidence for completion. Kata validates each close. The automatic parent of a session's plan closes when the session ends and its children are closed.

dsh’s `allowParallelInProgress` setting must stay `true`.

dsh's plugin manager runs `pnpm add`, so pnpm must be on your `PATH`. Install the package into a profile; dsh adds its bundle layer, which inserts the plugin row:

```sh
dsh plugin --profile <profile> add @dangerboi/kata-dsh
```

To run a checkout instead: `git clone https://github.com/Dangerboi/kata-plugin`, `cd kata-plugin/plugins/dsh && bun run build`, then `dsh plugin --profile <profile> add <absolute path to kata-plugin/plugins/dsh>`.

Requires dsh 0.2.3-alpha.3 or later within 0.2, and Kata 0.24.0 or later (Kata starts its daemon on first use). Tested with dsh 0.2.3-alpha.4 and Kata 0.26.0. No Kata hook step: the plugin supplies Kata's contract, inbox and session attention. Check it with `/kata status`.

- `todo_write` plans into Kata. A list that disagrees with the Kata plan is refused, nothing changes, and the refusal names the Kata command to run instead. dsh items carry no evidence, so close an item's issue in the shell with `kata close <ref> --done --message '<what changed and how it was verified>' --test '<command>'` (or `--commit`, `--reviewed`, or `--pr` for a merged PR only), then send it `completed`.
- An item named `<project>#<short_id>: <action>` works and logs on that existing ticket.
- A subagent the lead starts gets its own Kata issue and teammate when its prompt names a plan item or a ticket. If it ends with the issue open, the issue goes back to the lead for review.
- A subagent's `kata` commands must run as its teammate: one that does not is refused with the exact command to run. `--as` and assigning `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER` are refused.
- A write, edit or Git message that would add a Kata ref the session works is refused. `refGuard: false` turns this off.
- Settings go in the plugin row's `config` in the profile's `cordis.patch.yml` (`executable`, `ref`, `defaultProject`, `author`, `teammate`, `refGuard`, `contract`, `liveInbox`, `debugFile`, `todoTool`, `subagentTool`); a key the plugin does not know is reported at start and in `/kata status`; `liveInbox` defaults to on, and `todoTool` and `subagentTool` default to `todo_write` and `subagent`, respectively:

```yaml
- id: kata
  config:
    defaultProject: vault
```

Documentation: [dsh reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/dsh.md), [installation](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md#dsh), [completion rules](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/closing-rules.md), [limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md). If the model's own `kata` commands fail with `a kata daemon in another PID namespace owns this store`, dsh's default `workspace-write` shell sandbox cannot reach the daemon: run dsh with `--permission-mode danger-full-access` (see the [reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/dsh.md#the-models-kata-commands-under-the-sandbox)).

MIT licensed. Source: [Dangerboi/kata-plugin](https://github.com/Dangerboi/kata-plugin).
