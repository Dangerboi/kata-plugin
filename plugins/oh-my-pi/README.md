# kata-omp

[Kata](https://github.com/kenn-io/kata) work tracking for [oh-my-pi](https://github.com/can1357/oh-my-pi). omp's plans, and the `task` subagents that work their items or name a ticket, become Kata issues with attributed ownership and evidence for completion. Kata validates each close; automatic parents close after their children finish.

```sh
omp plugin install @dangerboi/kata-omp
```

Or from the plugin marketplace, which loads under the same package name, so install one or the other:

```sh
omp plugin marketplace add Dangerboi/kata-plugin
omp plugin install kata@kata-plugin
```

A marketplace install from before the npm package is still named `kata-omp`, and omp loads it beside the npm package. Upgrade it first (`omp plugin marketplace update kata-plugin`, then `omp plugin upgrade kata@kata-plugin`) or uninstall it; if both are already installed, uninstall one.

Restart omp, then pick Kata under `/settings` → Tools → Todos → Todo Backend (`todo.backend: kata`); until then omp's todo list stays out of Kata. Requires oh-my-pi 19.3.0 or later and Kata 0.24.0 or later (Kata starts its daemon on first use). No Kata hook step is needed. Tested with oh-my-pi 19.8.14 and Kata 0.28.0. For stock pi, install [`@dangerboi/kata-pi`](https://www.npmjs.com/package/@dangerboi/kata-pi) instead.

- omp's own `todo`, `/todo` and HUD keep running; the plugin mirrors each change to the list into Kata, with every task a child issue. A repo with no Kata project plans in the project named by `KATA_DEFAULT_PROJECT` (labeled with the repo), or else in its inferred project.
- `todo done` on a task whose Kata issue is still open is refused, before omp commits it, with the `kata close` command to run first, so every close carries evidence Kata accepted.
- An item named `<project>#<short_id>: <action>` works and logs on that existing ticket. It can be marked done while the ticket stays open: the ticket's last open item sets `todo.status=completed` on it, and the agent closes the ticket once its work is reviewed and merged. `done` is still refused on an item of a delegated ticket and on the last item of a ticket someone else holds.
- With Kata as the todo backend, omp 19.4.0 or later and `extensionRenderers.transcriptPresenters` on, omp's stop-time todo reminder card is labeled with the plan parent (just `Kata` without one) and gives each open item's Kata ref; a reminder with no Kata ref in it keeps omp's own card.
- Typing `#` and part of a ticket id or title in the prompt offers matching open Kata issues.
- A `task` subagent whose task names a plan item or a ticket works that issue. Any other subagent that exits with a report has its report posted as a comment on the plan parent, or on the item's issue when its task named a blocked item, which it is not assigned.
- Kata inbox requests for `KATA_INBOX_USER` (`<actor>/<name>`) reach the main session live, even while it is idle. Set `KATA_TEAMMATE=<name>` too, or replies to the lead's comments never reach that inbox (`/kata status` says so). With `KATA_INBOX_USER` unset and `KATA_OMP_SESSION_INBOX` on, the main session reads a derived address, `<actor>/omp-<folder>-<id6>` (or `<actor>/<KATA_TEAMMATE>`), once Kata's daemon names the actor. Each delegate reads its own inbox, `<actor>/<teammate>`, when the lead has a session address (set or derived), before each prompt and again on its tool results while it works, and its assignment note names that address.
- Without `KATA_REF`, session attention also covers a ticket the lead claims with `kata claim`, marks with `kata meta set <ref> work.attention ok`, or names with `/todo ref`; a ticket flagged `stuck` or `needs-human` keeps its flag.
- A `write`, `edit`, `ast_edit`, or `bash` `git commit`, `merge`, `tag` or `notes` message that would add a Kata ref the session works is refused, so the model describes the behaviour instead. `KATA_REF_GUARD=off` turns the ref guard off.
- `defaultProject`, `liveInbox`, `sessionInbox`, `delegateEffort`, `contractSource` and `refGuard` are omp plugin settings too: `omp plugin config set @dangerboi/kata-omp <key> <value>`, omp's plugins panel, or `.omp/plugin-overrides.json` for one project. Their variables (`KATA_DEFAULT_PROJECT`, `KATA_OMP_LIVE_INBOX`, `KATA_OMP_SESSION_INBOX`, `KATA_OMP_DELEGATE_EFFORT`, `KATA_CONTRACT_SOURCE`, `KATA_REF_GUARD`) still win when set to a value the plugin can read; see [settings](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/oh-my-pi.md#settings).

Documentation: [first session](https://github.com/Dangerboi/kata-plugin/blob/main/docs/tutorials/first-session.md), [installation](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md), [oh-my-pi reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/oh-my-pi.md), [completion rules](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/closing-rules.md), [limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md). Installing from a folder instead of npm: keep the folder intact; every `.ts` file in its `src` and `core` folders is a required module.

MIT licensed. Source: [Dangerboi/kata-plugin](https://github.com/Dangerboi/kata-plugin).
