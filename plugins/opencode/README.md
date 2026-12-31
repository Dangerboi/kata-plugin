# kata-opencode

[Kata](https://github.com/kenn-io/kata) work tracking for [OpenCode](https://opencode.ai). OpenCode's todo plans, and the delegates that name their items or a ticket, become Kata issues with attributed ownership and evidence for completion. Kata validates each close. The automatic parent of a session's plan closes when the session is deleted or archived and its children are closed.

Add the package to the `plugins` list in `opencode.json` (global or per project); OpenCode installs it on the next start:

```json
{ "plugins": ["@dangerboi/kata-opencode"] }
```

Requires OpenCode 2.2.7 or later, Kata 0.28.0 or later (Kata starts its daemon on first use). Tested with OpenCode 2.6.7 and Kata 0.28.0. Remove any other todo plugin first. Run `kata agent-hook install opencode` for Kata's contract, inbox and attention; with its `contract` option off the plugin does not add them, so the hook is required. With the option on (or `KATA_OPENCODE_CONTRACT=on`), the plugin adds the contract and the lead's inbox and starts session attention wherever no loaded Kata adapter does, so the hook becomes optional ([Use with Kata agent hooks](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/use-with-kata-agent-hooks.md#opencode)). A Kata adapter loaded from any file counts. Kata's hook starts attention at the first prompt of a root session and never ends it; the end comes from a launcher that runs `kata attention-hook end` in an `EXIT` trap ([Kata's recipe](https://github.com/kenn-io/kata/blob/main/docs/operations/agent-orchestration.md#keep-attention-truthful-with-hooks)), and the plugin writes none. Check it with `/kata status`; in the TUI `/kata:status` opens the same status in a dialog, and each start offers to install the hook when it is missing and no Kata adapter is loaded (a "Not now" is remembered) and names a Kata that cannot run.

- Install globally with `opencode plugin add @dangerboi/kata-opencode`; `opencode plugin check` lists a newer release, `opencode plugin update @dangerboi/kata-opencode` installs it (a bare package name stays on its installed version; `@dangerboi/kata-opencode@latest` follows the newest), and `opencode plugin remove @dangerboi/kata-opencode` removes a global install (for an entry in `opencode.json`, delete it from `plugins`).
- `todowrite` plans into Kata. A call whose list disagrees with the Kata plan is refused and carries the current list. A repo with no Kata project plans in the project named by `defaultProject` (labeled with the repo), or else in its inferred project.
- An item named `<project>#<short_id>: <action>` works and logs on that existing ticket.
- A delegate started by the lead (a `subagent` call) gets its own Kata issue and teammate when its prompt names a plan item or a ticket. It closes a plan item itself and leaves a ticket open for the lead to close, unless its prompt says "don't leave the Kata issue open". An issue it ends with open goes back to the lead for review; a plan item goes back with its comment alone when the prompt said "leave the Kata issue open" (or "every", "any" or "all" for "the", singular or plural) and it exited normally. A follow-up to the same delegate stays on its issue.
- A write, edit, patch, or `git commit`, `merge`, `tag` or `notes` message that would add a Kata ref the session works is refused, so the model describes the behaviour instead. The `refGuard` option (`off`, `0`, `false`, `no` or JSON `false`) or `KATA_REF_GUARD=off` (or `0`, `false`, `no`) turns the ref guard off.
- A subagent's `kata` commands in the `shell` tool run as its teammate; `--as` is refused, and so is assigning `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER` (as a prefix word, behind `env`, or with `export` and similar).
- Settings are plugin options in `opencode.json` (`executable` (the Kata executable the plugin runs), `ref`, `defaultProject`, `author`, `teammate`, `refGuard`, `debugFile`, `contract`), each falling back to a `KATA_*` variable in the server's environment. Put them in the entry's `options`:

```json
{ "plugins": [{ "package": "@dangerboi/kata-opencode", "options": { "defaultProject": "vault" } }] }
```

Documentation: [OpenCode reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/opencode.md), [installation](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md), [completion rules](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/closing-rules.md), [limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md). Installing from a checkout instead of npm: put the absolute path of the `plugins/opencode` directory in `plugins`. Its `package.json` `exports` resolves the plugin, so no wrapper is needed; keep the folder intact, because every `.ts` file in its `src` and `core` folders is a required module.

MIT licensed. Source: [Dangerboi/kata-plugin](https://github.com/Dangerboi/kata-plugin).
