# Kata Plugin

Kata work tracking for oh-my-pi, pi, OpenCode, Claude Code, Codex, dsh (the DeepSeek Harness), Antigravity and Hermes Agent. Plans, and the delegations that name their items or a ticket, become Kata issues with attributed ownership and evidence for completion. Kata validates each close; automatic parents close after their children finish.

| Plugin | Tracks |
| --- | --- |
| [oh-my-pi](docs/reference/oh-my-pi.md) | Plans and the task subagents that work them |
| [pi](docs/reference/pi.md) | Plans and delegate Pi processes |
| [OpenCode](docs/reference/opencode.md) | Plans, as one whole-list `todowrite` tool checked against Kata, and the `subagent` delegates that work them |
| [Claude Code](docs/reference/claude-code.md) | Plans, as one `todo` tool in place of the task tools, and the agents that work them: `Agent` subagents, Workflow agents and teammates |
| [Codex](docs/reference/codex.md) | Native `update_plan` lists and the subagents a lead spawns |
| [dsh](docs/reference/dsh.md) | Plans, as dsh's own `todo_write` checked against Kata, and the `subagent` delegates that work them |
| [Antigravity](docs/reference/antigravity.md) | Plans, as the lead's `task.md` checklist, and the `invoke_subagent` children that work them |
| [Hermes Agent](docs/reference/hermes.md) | Plans, as Hermes's own `todo_list` checked against Kata, and the `delegate_task` children that work them |

## Quick start

Install the plugin for your host, run the Kata hook step if the table asks for it, then check it with `/kata status` inside the host.

| Host | Install | Kata's hook | Check it worked |
| --- | --- | --- | --- |
| oh-my-pi | `omp plugin marketplace add Dangerboi/kata-plugin`<br>`omp plugin install kata@kata-plugin`<br>then pick Kata under `/settings` → Tools → Todos → Todo Backend | None | `/kata status` |
| pi | `pi install npm:@dangerboi/kata-pi` | Optional: `kata agent-hook install pi` | `/kata status` |
| OpenCode | add `{ "plugins": [{ "package": "@dangerboi/kata-opencode", "options": {} }] }` to `opencode.json` | Required: `kata agent-hook install opencode` | `/kata status` |
| Claude Code | `/plugin install kata-cc --marketplace Dangerboi/kata-plugin` | Required unless the plugin's `contract` option is on (it replaces the contract; the inbox is always the plugin's; the plugin then writes session attention itself unless Kata's attention hooks are installed): `kata agent setup claude`. With the option on and Kata 0.26.0 or later, optionally `kata agent-hook install claude --contract=false` for Kata's attention, which covers only the `KATA_REF` issue, not any other ticket such as a claimed one | `/kata status` |
| Codex | `codex plugin marketplace add Dangerboi/kata-plugin`<br>`codex plugin add kata-codex@kata-plugin` | Required: `kata agent-hook install codex` | `sh ~/.codex/plugins/cache/kata-plugin/kata-codex/<version>/src/run.sh status` |
| dsh | `dsh plugin --profile <profile> add @dangerboi/kata-dsh` (needs pnpm on PATH) | None | `/kata status` |
| Antigravity | `agy plugin install plugins/antigravity`; needs Node 22 or later | Required: `kata agent-hook install antigravity` ([what it adds](docs/how-to/use-with-kata-agent-hooks.md#antigravity)) | `agy plugin validate --strict plugins/antigravity` |
| Hermes Agent | `hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable`, in each profile; needs Node 22 or later | Optional: `kata agent-hook install hermes`, then approve its hooks in an interactive `hermes`, or set `hooks_auto_accept: true` for the gateway and cron ([what it adds](docs/how-to/use-with-kata-agent-hooks.md#hermes)) | `/kata status` |

Kata starts its daemon on first use. The [install guide](docs/how-to/install.md) has the other install routes (npm for oh-my-pi, a local checkout), updates and plugin options; [Use with Kata agent hooks](docs/how-to/use-with-kata-agent-hooks.md) says what each hook adds. Then follow the [first session tutorial](docs/tutorials/first-session.md).

Videos:

Oh-my-pi:

https://github.com/user-attachments/assets/8681b30a-9241-4a27-8deb-b3f2c17a6f85

Pi:

https://github.com/user-attachments/assets/fec1bb87-c4e1-46ad-b2ed-3ed5ff8cd2b6

OpenCode:

https://github.com/user-attachments/assets/740ec27e-1edb-479b-bd41-f00073ff748d

Claude Code:

https://github.com/user-attachments/assets/250e6602-7761-4e98-b266-ad2356caae85

Host behavior, inbox delivery, the ref guard and per-host settings are in the references: [oh-my-pi](docs/reference/oh-my-pi.md), [pi](docs/reference/pi.md), [OpenCode](docs/reference/opencode.md), [Claude Code](docs/reference/claude-code.md), [Codex](docs/reference/codex.md), [dsh](docs/reference/dsh.md), [Antigravity](docs/reference/antigravity.md) and [Hermes Agent](docs/reference/hermes.md).

Needs Kata and the selected harness at the versions in the [compatibility table](docs/how-to/install.md#compatibility). Plan tools report incompatible installations; see [runtime compatibility](docs/how-to/install.md#runtime-compatibility). The omp plugin delegates session attention to `kata agent-hook attention-native`. Bun and Node are needed for development.

Start with the [first session tutorial](docs/tutorials/first-session.md), [installation guide](docs/how-to/install.md), [binding work to an issue](docs/how-to/bind-work-to-an-issue.md), [tracking Workflow agents](docs/how-to/track-workflow-agents.md), [glossary](GLOSSARY.md), [ready-queue guide](docs/how-to/work-a-ready-queue.md), or [development guide](docs/development.md). See [completion rules](docs/reference/closing-rules.md) and [limits](docs/explanation/limits.md) before adopting automatic closure.

For the proposed changes to MCP support, see the [tool integration roadmap](docs/explanation/tool-integration-roadmap.md).

Originally created by [salmonumbrella](https://github.com/salmonumbrella).
