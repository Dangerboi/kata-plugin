---
type: Guide
title: Install the Kata plugin for your host
description: How to install the Kata plugin for oh-my-pi, pi, OpenCode, Claude Code, Codex, dsh, Antigravity and Hermes Agent, with the Kata and host versions each release was tested against.
generated: { by: omp/claude-opus-5-6, at: "2026-12-28T19:09:31Z" }
---

# Install

Install Kata 0.28.0 or later (see [Compatibility](#compatibility); on an older Kata, see [If you are on an older Kata](#if-you-are-on-an-older-kata)). Oh-my-pi, pi, OpenCode, Claude Code, Codex, dsh, Antigravity and Hermes need no Kata project in the folder: a folder without a Kata project uses `KATA_DEFAULT_PROJECT` or its inferred project (see the [oh-my-pi reference](../reference/oh-my-pi.md)). These plugins use `agent-contract-hook`, revision guards, typed evidence, `audit closes`, and `events`.

## Compatibility

| Host | Minimum host | Tested host | Minimum Kata | Tested Kata | Notes |
| --- | --- | --- | --- | --- | --- |
| oh-my-pi | 19.3.0 | 19.8.15 | 0.28.0 | 0.28.0 | An older omp gets a notice instead of the todo backend. Transcript presenters need 19.4.0 or later with `extensionRenderers.transcriptPresenters`. |
| pi | 1.2.0 (the declared peer range; not checked at run time) | 1.12.0 | 0.28.0 | 0.28.0 | Optional: pi-subagents 0.90.0 and 0.91.0 (tested); its children bind themselves to Kata ([Pi reference](../reference/pi.md#pi-subagents)). |
| OpenCode | 2.2.7 | 2.6.7 | 0.28.0 | 0.28.0 | An older OpenCode still loads the plugin; `/kata status` marks it `(below 2.2.7)`. After upgrading Kata, rerun `kata agent-hook install opencode` with your original flags and restart OpenCode. |
| Claude Code | 2.1.334 | 2.1.358 | 0.28.0 | 0.28.0 | The mod API is early access: a later Claude Code release can need a plugin update. An older Claude Code may lack `session.load`, which the plugin hooks: 2.1.332 refuses to load it. |
| Codex | 0.174.0 | 0.180.0 | 0.28.0 | 0.28.0 | Needs `[tools.update_plan] enabled = true` and trusted hooks ([Codex reference](../reference/codex.md)). The tests feed hook payloads captured from Codex 0.174.0, and a fork's from 0.179.0; Codex 0.180.0 was run live. |
| dsh | 0.2.3-alpha.3 (the declared `engines.dsh` range `>=0.2.3-alpha.3 <0.5.0-0`; dsh checks it, see [dsh](#dsh)) | 0.4.0-rc.1 | 0.28.0 | 0.28.0 | The DeepSeek Harness. Its plugin API is alpha, so the range stops below 0.5.0: a new minor can break the plugin API, and the range widens only after the plugin is retested on it. |
| Antigravity | 1.5.23 | 1.6.4 | 0.28.0 | 0.28.0 | The hooks need Node 22 or later ([Antigravity](#antigravity)). The tests feed hook payloads captured from agy 1.5.23; agy 1.6.4 was run live. |
| Hermes Agent | 1.0.2 | 1.1.2 | 0.28.0 | 0.28.0 | The tests feed hook payloads captured from Hermes 1.0.2, and CI runs that release; Hermes 1.1.2 was run live. Install in each profile; the sidecar needs Node 22 or later ([Hermes](#hermes)). |

To check another host release, see the smoke tests in [development](../development.md).

### If you are on an older Kata

Upgrade Kata to 0.28.0 or later before you update the plugin. If you cannot upgrade yet, stay on the last plugin version that supports your Kata; later versions refuse it.

| Host | Last version | Its minimum Kata | How to stay on it |
| --- | --- | --- | --- |
| oh-my-pi | kata-omp 6.6.0 | 0.24.0 | `omp plugin install @dangerboi/kata-omp@6.6.0`. The marketplace installs from `main`, so uninstall a marketplace install first ([Oh-my-pi](#oh-my-pi)). |
| pi | kata-pi 4.6.0 | 0.24.0 | `pi install npm:@dangerboi/kata-pi@4.6.0` |
| OpenCode | kata-opencode 3.5.0 | 0.27.0 | Write the package in `opencode.json` as `@dangerboi/kata-opencode@3.5.0`, in place of the entry you have: `opencode plugin add` would add a second one. |
| Claude Code | kata-cc 3.14.0 | 0.24.0 | The marketplace cannot be pinned: it installs the newest release. An installed 3.14.0 stays until the plugin is updated. To run 3.14.0 later, check out the tag `claude-code-v3.14.0` and start each session with `claude --plugin-dir /path/to/kata-plugin/plugins/claude-code`. |
| Codex | kata-codex 0.10.0 | 0.24.0 | Add the marketplace at the release tag: `codex plugin marketplace add Dangerboi/kata-plugin --ref codex-v0.10.0`, then `codex plugin add kata-codex@kata-plugin`. If you have the marketplace already, run `codex plugin marketplace remove kata-plugin` first. |
| dsh | kata-dsh 0.9.0 | 0.24.0 | `dsh plugin --profile <profile> add @dangerboi/kata-dsh@0.9.0` |
| Antigravity | kata-antigravity 0.10.0 | 0.25.0 | Check out the tag `antigravity-v0.10.0` and run `agy plugin install /path/to/kata-plugin/plugins/antigravity` from it. |
| Hermes Agent | kata-hermes 0.8.0 | 0.24.0 | Hermes pins to a full commit hash, not a tag. The commit of `hermes-v0.8.0`: `hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable --ref 645db640abcf1ba1430dbfdbcd613195446905ce`. Add `--force` to replace an installed version. |

After you upgrade Kata, leave the pin and get the newest plugin like this:

- **oh-my-pi:** `omp plugin upgrade @dangerboi/kata-omp`
- **pi:** `pi install npm:@dangerboi/kata-pi`
- **OpenCode:** change the entry in `opencode.json` to `@dangerboi/kata-opencode@latest`, which follows each new release.
- **Claude Code:** the two update commands in [Claude Code](#claude-code), and start sessions without `--plugin-dir`.
- **Codex:** `codex plugin marketplace remove kata-plugin`, then the install commands in [Codex](#codex).
- **dsh:** `dsh plugin --profile <profile> add @dangerboi/kata-dsh@latest`; in the first day after a release, name the version instead ([dsh](#dsh)).
- **Antigravity:** update the checkout and install the plugin from it again.
- **Hermes:** `hermes plugins remove kata`, then the install command in [Hermes](#hermes). Installing over a pinned copy keeps the pin.

## Runtime compatibility

Every plugin checks `kata version --json` before using the CLI. It must report JSON schema 1 (`kata_api_version: 1`) and a release, or a build from a tag (check out the release tag, then `make install`), at or above the minimum Kata; `dev` builds and bare commit hashes are refused. A refused Kata makes plan tools fail with an upgrade or installation message (Kata error code `unsupported_version`); missing executables, unreachable Kata and timed-out probes still use the local plan fallback. Claude Code, pi and omp show one notice when the first session starts, naming the problem (Kata cannot be started, is below the minimum or does not prove its release, or is unreachable) and its fix: a toast in Claude Code, a warning in pi and omp. dsh writes one `[kata]` line on stderr at start. Hermes gives the notice to the lead's first prompt. The OpenCode TUI shows a dialog at each start with the same fix (and offers to install a missing hook); headless `opencode run` and Antigravity show no notice, and `/kata status` (OpenCode) shows the fix. Codex shows the notice in the SessionStart `systemMessage`, at each SessionStart (startup, resume or clear) while the problem lasts, and names the status script command to run ([Codex reference](../reference/codex.md#warnings)). Claude Code also names a missing Kata hook when the `contract` option is off. `/kata status` shows the same fix next to the failing row. Background contract injection and plugin-managed attention hooks skip a refused Kata quietly. Install a release with Homebrew, a release archive, `kata update`, `go install go.kenn.io/kata/cmd/kata@latest`, or, from a clone, check out a release tag (clean) and run `make install`, then retry.

Kata counts a build past a tag, or a `-dirty` one, as a development build. The plugin accepts it, but its daemon refuses to upgrade an existing database unless `KATA_ALLOW_DEV_MIGRATION=1` is in the environment of the `kata` command that starts the daemon (or the daemon runs with `--allow-dev-migration`). For a daemon the plugin starts, that is the host's environment. Build from a clean checkout of the tag to avoid it.

## Oh-my-pi

No Kata hook step: the plugin supplies the contract and attention itself. Check the install with `/kata status`.

Needs the oh-my-pi version in [Compatibility](#compatibility): the plugin registers a todo backend whose `apply` omp asks before a `todo` call commits, and that release also fixes omp crashing when it resumes a session that holds a refused `task` delegation. On an older omp the plugin shows a notice once per session, and only the main session's `todo` calls go unchecked; the delegate guard, the ref guard and the `task` reservation still refuse.

```sh
omp plugin marketplace add /path/to/kata-plugin
omp plugin install kata@kata-plugin
```

Restart omp, then select Kata as omp's todo backend: open `/settings`, go to Tools → Todos → Todo Backend and pick Kata. The setting is `todo.backend` in omp's `config.yml` (default `native`), so you can also set it there:

```yaml
todo:
  backend: kata
```

After selecting it, run `/kata status` again: its `todos` line reads `kata`. The plugin does not change the setting itself. Until Kata is selected, omp's todo works as it does without the plugin: nothing reaches Kata, no `todo` call is refused, and each session shows one notice naming the setting, which `/kata status` repeats. omp's own todo tool, `/todo`, HUD and reminders keep running either way, so leave omp's todo tool on (`todo.enabled`, the default).

To update, refresh the marketplace first: `upgrade` reads plugin versions from omp's cached copy of the marketplace, which it does not fetch, so without the first line it reports the version you already have.

```sh
omp plugin marketplace update kata-plugin
omp plugin upgrade kata@kata-plugin
```

Then restart omp.

The plugin is also on npm as `@dangerboi/kata-omp`, listed on [omp packages](https://omppackages.com). npm gets each released version; the marketplace installs from the repository's `main` branch.

```sh
omp plugin install @dangerboi/kata-omp
omp plugin upgrade @dangerboi/kata-omp
```

Use one install or the other. Both register the package name `@dangerboi/kata-omp`, so omp loads the plugin once: the marketplace install refuses while the npm package is installed, and an npm install over a marketplace install shares its slot. To switch, `omp plugin uninstall` the one you have first.

A marketplace install from before the npm package is registered as `kata-omp`, which omp does not match to the npm name: with both installed, omp loads the plugin twice, and the marketplace upgrade then fails on the name conflict. Upgrade that install (the two update commands above) or uninstall it before installing from npm. If both are already installed, uninstall one of them.

Optional: send the plans of repos that have no Kata project to one Kata project, labeled with the repo name, by exporting it where omp runs:

```sh
export KATA_DEFAULT_PROJECT=vault
```

Optional: record the agent session on each close, with a link to it in AgentsView. See [Record agent sessions on closes](record-session-transcripts.md).

To try it without installing:

```sh
omp --no-extensions -e /path/to/kata-plugin/plugins/oh-my-pi/src/kata.ts
```

To check another omp release, run `bun run smoke:omp` from a checkout (see [development](../development.md#smoke-test-against-a-real-omp)).

## Pi

Needs the pi version in [Compatibility](#compatibility). Kata's hook is optional: `kata agent-hook install pi` adds Kata's native contract and attention ([Use with Kata agent hooks](use-with-kata-agent-hooks.md#pi)). Without it, `KATA_PI_ATTENTION=on` has the plugin write session attention. `kata agent-hook install pi --contract=false` adds Kata's attention only and leaves the contract and the inbox to the plugin. Check the install with `/kata status`.

```sh
pi install npm:@dangerboi/kata-pi
# or, from a checkout:
pi install /path/to/kata-plugin/plugins/pi
```

The root manifest supports `pi install git:github.com/Dangerboi/kata-plugin`. Pi still cannot select a repository subdirectory through a Git URL; appending `/plugins/pi` changes the clone URL. Use the root shim or a local plugin directory.

To run a checkout for one session: `pi -ne -e /path/to/kata-plugin/plugins/pi` (`-ne` is `--no-extensions`). Without `-ne`, pi also loads an installed copy of the plugin, and the run stops with `Tool "todo" conflicts with …`. `-ne` leaves out every discovered extension and package for that run, so nothing needs uninstalling; the `-e` path still loads. It leaves out Kata's native adapter too; add `-e ~/.pi/agent/extensions/kata.js` when the run needs it. Keep each plugin directory intact: every `.ts` file in its `src` and `core` folders is a required module. Do not overwrite the native adapter at the user extension path `kata agent-hook install pi` writes (`~/.pi/agent/extensions/kata.js`).

The omp marketplace identifies the plugin as `kata@kata-plugin`. The same catalog lists `kata-pi` (source `plugins/pi`) so tools that read the catalog, such as Skillshare, can install the pi build from the Git URL; it is for pi, and under omp its entry exits without loading. On npm the pi build is `@dangerboi/kata-pi` and the omp build is `@dangerboi/kata-omp`. omp packages lists the pi build too, as untested on omp; installed into omp it registers nothing, so install `@dangerboi/kata-omp` there. The root pi shim does not make the OMP package a pi extension.

## OpenCode

Needs the OpenCode version in [Compatibility](#compatibility). Add the package to the `plugins` list of `opencode.json` (global, or in the project folder):

```json
{
  "plugins": [
    { "package": "@dangerboi/kata-opencode", "options": {} }
  ]
}
```

Or install it globally with `opencode plugin add @dangerboi/kata-opencode`, which adds it to your global configuration; set its options in `opencode.json`. An entry with a bare package name stays on the version it installed: `opencode plugin check` reports a newer release and `opencode plugin update @dangerboi/kata-opencode` installs it (without a package name it updates every outdated plugin). Write the entry as `@dangerboi/kata-opencode@latest` and OpenCode follows the newest release by itself, checking on startup and every 24 hours. To remove a global install, run `opencode plugin remove @dangerboi/kata-opencode`; for an entry in `opencode.json` delete it from `plugins`. The plugin's per-session state stays in OpenCode's plugin storage.

To load a checkout instead of the npm package, point `package` (or a plain string entry) at the absolute path of the `plugins/opencode` directory:

```json
{ "plugins": ["/path/to/kata-plugin/plugins/opencode"] }
```

The directory's `package.json` `exports` resolves the plugin, so no wrapper file is needed. OpenCode refuses a bare file path such as `plugins/opencode/src/kata.ts`. Keep `plugins/opencode` intact: every `.ts` file in its `src` and `core` folders is a required module.

Plugin options (all optional) go in the `options` object: `executable`, `ref`, `defaultProject`, `author`, `teammate`, `contract`, `refGuard`, `debugFile`. Each falls back to a variable in the server's environment (see the [reference](../reference/opencode.md#settings)):

```json
{ "package": "@dangerboi/kata-opencode", "options": { "defaultProject": "vault", "teammate": "lead" } }
```

Variables you export in the shell that starts a client reach the plugin only with `opencode run --standalone`. The default background service does not see them, and a second client on the same server does not change them. Use plugin options, or set the variable in the service's environment.

Kata's hook is required unless the `contract` option is on: with it off (the default), the plugin does not inject Kata's contract, inbox or attention. Kata's hook starts session attention at the first prompt of a root session and never ends it; the end comes from a launcher that runs `kata attention-hook end` in an `EXIT` trap ([Kata's recipe](https://github.com/kenn-io/kata/blob/main/docs/operations/agent-orchestration.md#keep-attention-truthful-with-hooks)), and the plugin never writes that end. Install it:

```sh
kata agent-hook install opencode
```

Check it with `/kata status` (in the TUI, `/kata:status` opens it in a dialog). Each time the TUI starts it checks once, on the server, that Kata can serve the folder: if Kata cannot be started, is unreachable or is below the minimum, one dialog names the fix; if Kata's contract hook is missing (or writes attention only) and no Kata adapter is loaded, the dialog offers to run `kata agent-hook install opencode`. A "Not now" is remembered, so the same missing hook is not offered again until the hook state changes; the other dialogs show at every start until fixed. A headless `opencode run` has no TUI and shows nothing, so `/kata status` stays the check there. After upgrading Kata, rerun `kata agent-hook install opencode` with your original flags and restart OpenCode. Install it without `--contract=false` unless the plugin's `contract` option is on: that option installs attention only, which with the plugin's option off leaves OpenCode with no contract and no inbox, and `/kata status` then shows `attention only (user) — turn on the plugin's contract option, or run kata agent-hook install opencode`. With the `contract` option on, the plugin supplies the contract, the lead's inbox and the start of attention wherever no loaded Kata adapter does. See [Use with Kata agent hooks](use-with-kata-agent-hooks.md#opencode). Optional: record the agent session on each close; the plugin sets agent `opencode` and the session id ([Record agent sessions on closes](record-session-transcripts.md)).

To check another release, run `bun run smoke:opencode` from a checkout (see [development](../development.md#smoke-test-against-a-real-opencode)).

The TUI sidebar shows the plan with no extra setting. Set `experimental.todo: true` in `opencode.json` only if you want the plan in the desktop composer pill too.

## Claude Code

The mod API is early access; see the [limits](../explanation/limits.md#claude-code) and [Compatibility](#compatibility).

If Claude Code still has the earlier adapter, `kata@kata-plugin` 0.2.0 (removed in kata-plugin 1.3.0), replace it from a shell instead of the install below. The adapter also files delegates as Kata issues, so with both installed a delegate's work is recorded twice; and its marketplace copy predates `kata-cc` (and may have been added from `salmonumbrella/kata-plugin`), so it needs an update before the install:

```sh
claude plugin uninstall kata@kata-plugin
claude plugin marketplace update kata-plugin
claude plugin install kata-cc@kata-plugin
```

In Claude Code:

```
/plugin install kata-cc --marketplace Dangerboi/kata-plugin
```

Or from a shell:

```sh
claude plugin marketplace add Dangerboi/kata-plugin
claude plugin install kata-cc@kata-plugin
```

`kata-cc` runs in Claude Code only. Codex reads this repository's Claude Code marketplace too, so `codex plugin add kata-cc@kata-plugin` installs it (from the `release/claude-code` branch) and reports it enabled, but Codex cannot load it and it tracks nothing there.

The plugin is active in the session you install it in and in every later one; there is no restart. It replaces Claude Code's task tools with Kata's `todo` in every folder, with no configuration. It has no npm package: the marketplace installs it from the `release/claude-code` branch of the repository, which gets a plugin-only commit of each stable release, so unreleased changes on `main` never reach an install. Claude Code needs git 2.25 or later on `PATH` to fetch it. A marketplace added from a local folder installs from that branch too, not from the folder. To run a checkout, load its folder with `--plugin-dir` (below); for that run it takes the place of an installed `kata-cc`.

To update, refresh the marketplace first, then update and reload:

```sh
claude plugin marketplace update kata-plugin
claude plugin update kata-cc@kata-plugin
```

Then run `/reload-plugins` in a running session. A change reaches an installed copy only when a release moves the branch to a new `version`.

To run a checkout, or for one run without installing: `claude --plugin-dir /path/to/kata-plugin/plugins/claude-code`.

Run `kata agent setup claude` for Kata's contract and attention; it is required unless the plugin's `contract` option is on. The option replaces the contract; the inbox is always the plugin's. With it on, the plugin writes session attention for the refs Kata's attention hooks do not cover (all of them without the hooks). Check it with `/kata status`. See [Use with Kata agent hooks](use-with-kata-agent-hooks.md#claude-code). Options (`liveInbox`, `refGuard`, `contract`, `kataExecutable`, `debugFile`) are listed in the [reference](../reference/claude-code.md#settings). Optional: send the plans of repos that have no Kata project to one Kata project by exporting `KATA_DEFAULT_PROJECT` where Claude Code runs. The close of each task records the Claude Code session ([Record agent sessions on closes](record-session-transcripts.md)).

With the `contract` option on, you can install Kata's attention hooks without its contract: `kata agent-hook install claude --contract=false`. Kata then writes session attention for `KATA_REF`, the plugin supplies the contract and writes attention for every other ticket it starts it on, and `kata agent setup --check claude` reports the Claude Code hooks as ok, with "(contract supplied elsewhere)", as does `kata doctor`. Each ref has one writer: Kata's hook for `KATA_REF`, the plugin for any other ticket (claimed tickets, `/todo ref`, restored parents); with `KATA_REF` set, a claim, `/todo ref` or `work.attention ok` mark starts no attention, as without the hook. With the option off, that hook leaves the session with no contract, and `/kata status` shows `attention only (user) — turn on the plugin's contract option, or run kata agent-hook install claude`. `kata agent setup claude` keeps the contract off after that; `kata agent-hook install claude` adds it back.

To check another release, run `bun run validate:claude` and `bun run test:claude`, and, when a login and a few cents of spend are acceptable, `bun run smoke:claude` from a checkout (see [development](../development.md#smoke-test-against-a-real-claude-code)).

## Codex

Install Bun 1.4 or later to run the Codex hooks (the plugin's launcher looks for it on the PATH Codex gives hooks, then in `~/.bun/bin` and the usual install folders), then install the Codex plugin and Kata's native hooks:

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Enable Codex's native plan tool with `[tools.update_plan] enabled = true`, then trust the plugin's hooks in `/hooks`; plugin hooks need no `[features]` entry. Check the install with the status command from the [plugin reference](../reference/codex.md#status).

Install Kata's hook without `--contract=false` unless `KATA_CODEX_CONTRACT` is on: that option installs attention only, which with the switch off leaves Codex with no contract, and the status script shows `attention only (user) — set KATA_CODEX_CONTRACT=on, or run kata agent-hook install codex`. With `KATA_CODEX_CONTRACT=on` in the environment Codex starts its hooks with, the plugin supplies the contract and `KATA_REF`'s session attention wherever Kata's hook does not ([Use with Kata agent hooks](use-with-kata-agent-hooks.md#codex)).

The model's own `kata` commands need the daemon, and Codex's `workspace-write` sandbox, which has no network access unless you allow it, blocks the daemon's socket (reported on Codex 0.180.0): `kata close` fails with `operation not permitted`, so the model cannot close a step from its shell, though the plan still reaches Kata (hooks run outside the sandbox). Allow network access in that sandbox in `config.toml`:

```toml
[sandbox_workspace_write]
network_access = true
```

This opens the network to every command the model runs in the sandbox, not only to `kata`. See the [reference](../reference/codex.md#the-models-kata-commands-under-the-sandbox).

To update, refresh the marketplace, install the plugin again, and rerun Kata's hook installer (Kata 0.26.0 changed the SessionEnd timeout to 3 s, and Kata 0.27.0 changed the hook's matchers to cover forked sessions, so rerun it after upgrading Kata too; the status script shows an older hook as `outdated`):

```sh
codex plugin marketplace upgrade kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

To remove it, run `codex plugin remove kata-codex@kata-plugin` and `kata agent-hook uninstall codex`. The [reference](../reference/codex.md#update) lists what the install writes and what each step leaves behind.

## dsh

Needs the dsh version in [Compatibility](#compatibility). Install the npm package into a profile; dsh installs it with its bundle layer, which adds the plugin row. dsh's plugin manager runs `pnpm add`, so pnpm must be on your `PATH`.

```sh
dsh plugin --profile <profile> add @dangerboi/kata-dsh
```

To update, add the newest release over it with `dsh plugin --profile <profile> add @dangerboi/kata-dsh@latest`; dsh loads it at its next start. pnpm installs a version only once it is a day old (its `minimumReleaseAge` default). In the first day after a release, name the version instead (`add @dangerboi/kata-dsh@<version>`): `@latest` leaves the installed version in place without a word, and a first install without a version gets the release before, which dsh refuses when it is newer than that release supports. `dsh plugin --profile <profile> remove @dangerboi/kata-dsh` removes the package and its bundle layer.

To run a checkout instead, build the plugin first (dsh loads `lib/kata.js`, not the TypeScript source), then add the folder, which the profile links:

```sh
git clone https://github.com/Dangerboi/kata-plugin
cd kata-plugin/plugins/dsh && bun run build
dsh plugin --profile <profile> add <absolute path to kata-plugin/plugins/dsh>
```

The profile links the folder, so after a `git pull` run `bun run build` again; dsh loads the new `lib/kata.js` at its next start. A profile holds one copy of the package. To move from a linked checkout to npm, run `dsh plugin --profile <profile> add @dangerboi/kata-dsh@latest`: the bare name without `@latest` leaves the link in place even though pnpm prints that it replaced it. Adding the folder replaces an npm install. Restart dsh afterwards.

dsh checks the plugin's `engines.dsh` range (`>=0.2.3-alpha.3 <0.5.0-0`, prereleases count) in `@deepseek-ai/dsh-app-boot`, in `evaluatePluginCompatibility`, both when you run `dsh plugin add` and when the profile boots. A dsh outside the range is an error that names `dsh plugin allow-version`; see [troubleshooting](troubleshoot.md). The range has a ceiling, `<0.5.0-0`, which also excludes the prereleases of 0.5.0 (a plain `<0.5.0` would admit `0.5.0-alpha.1`). It is there because dsh is alpha and a new minor may break the plugin API: each new dsh minor is retested before the range widens (a release step in [development](../development.md#releases)). Install the dsh named in [Compatibility](#compatibility) by its exact version, `npm i -g @deepseek-ai/dsh@0.4.0-rc.1`, or any other inside the range. An npm tag (`latest`, `next`, `alpha`) can move past the range. `dsh --version` prints the dsh you have. The Desktop app bundles its own dsh runtime, and its plugin manager is the Desktop-installed command, not the npm one (the npm CLI refuses plugin management for the `desktop` profile): run `--version` on that command, and install kata-dsh there only when it prints a version inside the range.

Plugin options (all optional) go in the plugin row's `config`, in the profile's own `cordis.patch.yml`: `executable`, `ref`, `defaultProject`, `author`, `teammate`, `refGuard`, `contract`, `liveInbox`, `debugFile`. Each except `contract` falls back to a variable in the environment dsh starts with (see the [reference](../reference/dsh.md#settings)):

```yaml
- id: kata
  config:
    defaultProject: vault
    teammate: lead
```

A key the plugin does not know, or a value of the wrong kind, is reported once at start on dsh's stderr (`[kata] refguard is not an option; did you mean refGuard?`) and in the `warnings` row of `/kata status`. The first lead also writes one `[kata]` line: the first problem it finds (the executable is missing, Kata is below the minimum, the daemon is unreachable) with its fix, or `ready: workspace …`. The same lines go to `debugFile` when one is set.

Keep the native todo tool enabled and set `allowParallelInProgress: true` (the base bundle default). With `false`, Kata can keep issues for a list that dsh rejects.

No Kata hook step: the plugin supplies the contract, the inbox and session attention itself. Kata has no dsh harness, so the plugin writes attention under the `pi` harness name. Check the install with `/kata status`. dsh's `todo_write` items carry no evidence: close an item's issue in the shell with `kata close`, then send it `completed` (see the [reference](../reference/dsh.md#the-todo_write-tool)).

The model's own `kata` commands need the daemon, and dsh's default `workspace-write` permission preset runs the model's shell in another PID namespace, where Kata refuses to start a second daemon for the same store (`a kata daemon in another PID namespace owns this store … set KATA_SERVER to reach it`). Run dsh with `--permission-mode danger-full-access`, or with a profile whose preset is that, so `kata close` and a subagent's `kata comment` work; `--add-dir <KATA_HOME>` does not help. The plugin's own Kata calls are not affected. See the [reference](../reference/dsh.md#the-models-kata-commands-under-the-sandbox).

## Antigravity

Built for the hook payloads of Antigravity 1.5.23 (for the versions it was run live with, see [Compatibility](#compatibility)). It needs Node 22 or later on the `PATH` agy starts its hooks with, since every hook runs as `node ./hook.mjs`. Install the plugin from a checkout and install Kata's contract and attention hook:

```sh
agy plugin install /path/to/kata-plugin/plugins/antigravity
kata agent-hook install antigravity
```

Kata's hook supplies the contract and starts session attention; the plugin supplies the plan, the inbox and delegate binding (see the [reference](../reference/antigravity.md) and [Use with Kata agent hooks](use-with-kata-agent-hooks.md#antigravity)). Install it without `--contract=false` unless `KATA_ANTIGRAVITY_CONTRACT` is on: that option installs attention only, and with the switch off the plugin supplies no contract in its place. With `KATA_ANTIGRAVITY_CONTRACT=on` in the environment agy starts its hooks with, the plugin injects the contract and starts `KATA_REF`'s session attention wherever Kata's hook does not. It stores state under `PLUGIN_DATA`, which agy sets for an installed plugin (a hook run by hand uses `${XDG_STATE_HOME:-~/.local/state}/kata-antigravity`). Reinstall from the updated checkout after upgrading the plugin, and rerun `kata agent-hook install antigravity` after upgrading Kata.

## Hermes

Needs the Hermes Agent version in [Compatibility](#compatibility) and Node 22 or later for the plugin's sidecar (the `node` setting, else the Node Hermes installed, else `node` on `PATH`). Hermes keeps plugins per profile, so install and enable the plugin in each profile that should track work:

```sh
hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable
```

Hermes loads the plugin at its next start and tracks every session of the profile with no further setup. Optional: install Kata's hook, which then supplies the contract when Hermes runs in a Kata workspace (Hermes 1.0.2 and 1.1.2 run CLI sessions in a gateway started in its own folder, usually in none) and the attention of a `KATA_REF` that names its project:

```sh
kata agent-hook install hermes
```

Hermes runs Kata's shell hooks only once they are approved: approve them when an interactive `hermes` asks, or set `hooks_auto_accept: true` in the profile's `config.yaml`. The gateway and cron cannot ask, so without one of the two Hermes skips the hooks there and the plugin supplies the contract itself. Check the install with `/kata status`. Settings, updates and removal are in the [reference](../reference/hermes.md).

To check another Hermes release, run `bun run smoke:hermes` from a checkout (see [development](../development.md#smoke-test-against-a-real-hermes)).
