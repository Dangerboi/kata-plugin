# kata-pi

[Kata](https://github.com/kenn-io/kata) work tracking for [pi](https://pi.dev). Pi's plans, and the delegate pi processes that work their items or name a ticket, become Kata issues with attributed ownership and evidence for completion. Kata validates each close; automatic parents close after their children finish.

```sh
pi install npm:@dangerboi/kata-pi
```

Requires pi 1.2.0 or later, Kata 0.28.0 or later (Kata starts its daemon on first use). Kata's hook is optional: `kata agent-hook install pi`. Without it the plugin supplies the contract and inbox, and with `KATA_PI_ATTENTION=on` it also writes session attention where no loaded Kata adapter does. Tested with pi 1.12.0 and Kata 0.28.0. Remove any other todo extension first. Check the install with `/kata status`.

- `/todo` and the `todo` tool plan into Kata. A repo with no Kata project plans in the project named by `KATA_DEFAULT_PROJECT` (labeled with the repo), or else in its inferred project.
- An item named `<project>#<short_id>: <action>` works and logs on that existing ticket.
- Typing `#` and part of a ticket id or title in the editor offers matching open Kata issues.
- A child `pi` started from the main session gets its own Kata issue and teammate. It closes a plan task itself and leaves a ticket open for the lead to close. If it exits with the issue open, the issue goes back to the lead for review, or is restored if the child ran no tool.
- With `KATA_INBOX_USER` unset and `KATA_PI_SESSION_INBOX` on, a main session whose actor Kata's daemon names reads a derived address, `<actor>/pi-<folder>-<id6>` (or `<actor>/<KATA_TEAMMATE>`), and its children are handed it. Kata inbox requests for `KATA_INBOX_USER` (`<actor>/<name>`) (with `KATA_TEAMMATE=<name>` set too, so replies to the lead's comments reach it) reach an interactive or RPC main session as they arrive, even while idle or mid-run; `KATA_PI_LIVE_INBOX` set to `off`, `0`, `false` or `no` turns that off. Otherwise, as in `pi -p` and in children, they are read before each prompt and checked again on tool results while the agent works. A child's assignment note names its own inbox address.
- A `write`, `edit`, or `git commit`, `merge`, `tag` or `notes` message that would add a Kata ref the session works is refused, so the model describes the behaviour instead. `KATA_REF_GUARD=off` turns the ref guard off.
- Settings are variables only (`KATA_PI_EXECUTABLE`, `KATA_PI_DEBUG`, `KATA_PI_LIVE_INBOX`, `KATA_PI_ATTENTION`, `KATA_PI_SESSION_INBOX`, and the shared ones); the [reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/pi.md#settings) lists all seventeen, and `/kata status` shows where each value came from and warns about one it cannot read.

Documentation: [first session](https://github.com/Dangerboi/kata-plugin/blob/main/docs/tutorials/first-session.md), [installation](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md), [pi reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/pi.md), [completion rules](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/closing-rules.md), [limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md). Installing from a folder instead of npm: keep the folder intact; every `.ts` file in its `src` and `core` folders is a required module.

MIT licensed. Source: [Dangerboi/kata-plugin](https://github.com/Dangerboi/kata-plugin).
