---
type: Tutorial
title: Your first Kata-tracked session
description: A walkthrough of a first tracked session in a disposable Kata project on oh-my-pi, pi, OpenCode or Claude Code, from the first plan to an evidence-backed close.
generated: { by: claude-code/claude-fable-5-2, at: "2026-12-04T07:40:38Z" }
---

# First session

Use an empty exercise folder. Install your harness plugin using the [installation guide](../how-to/install.md), then create a disposable Kata project:

```sh
scratch=$(mktemp -d)
export KATA_HOME="$scratch/store"
unset KATA_SERVER KATA_DAEMON KATA_AUTH_TOKEN KATA_REF KATA_TEAMMATE KATA_INBOX_USER KATA_SESSION_ID
mkdir "$scratch/workspace"
cd "$scratch/workspace"
git init -b main
kata init --project example
```

Set a Git identity if one is not already configured. Keep this environment in the terminal that launches the harness.

## Oh-my-pi

Start OMP (versions: [compatibility](../how-to/install.md#compatibility)) and pick Kata under `/settings` → Tools → Todos → Todo Backend; nothing else needs configuring, and there is no Kata hook step. Run `/kata status` to check it worked. To see the default-project behavior, run it in a folder with no Kata project: the plan lands in the project registered for the folder, or in `KATA_DEFAULT_PROJECT` labeled with the folder name. Ask: “Use todo to plan two tasks: implement a small function, then test it. Before marking each task done, close its Kata issue with `kata close` and a substantive message and passing test or commit evidence. Let the plugin close the automatic parent.”

Use `/todo` to see omp's list. A `todo done` on a task whose Kata issue is still open is refused with the `kata close` command to run, so a task stays unfinished until Kata accepts its close. Once both children are closed, inspect `kata list --status all` and `kata show <parent-ref>`.

## Pi

Start pi with the package loaded. Kata's hook is optional on pi (`kata agent-hook install pi`); skip it for this exercise. Run `/kata status` to check it worked. Ask: “Use todo to plan two tasks: implement a small function, then test it. Complete each task with a substantive message and passing test or commit evidence. Let the plugin close the automatic parent.” `/todo` is supplied by this plugin. If the assistant stops with actionable work remaining, a bounded hidden reminder can request continuation. Pi tracks the child pi processes it starts; it has no other subagent concept.

Inspect the closed children and automatic parent with `kata list --status all`. Explicit `KATA_REF` parents remain manually managed in every harness.

## OpenCode

Add the plugin to `opencode.json` as the [installation guide](../how-to/install.md#opencode) shows, then install Kata's hook, which OpenCode needs for the contract and inbox:

```sh
kata agent-hook install opencode --local
```

`--local` installs into the exercise folder; without it the hook goes into your own user configuration.

Start the TUI with `opencode --standalone`. The exported `KATA_HOME` reaches the plugin only in standalone mode; the default background service would plan into your real Kata store. Run `/kata status` (or `/kata:status`, which opens the same status in a dialog only you see; on start the TUI also offers to install the hook when it is missing, remembering a "Not now", while `opencode run` shows no notice): it shows the Kata and OpenCode versions and `kata hook (project)` after a `--local` install, or `kata hook (user)` if you already installed it for your user; `none — run <command>` means the hook step did not take. Ask: “Use todowrite to plan two tasks: implement a small function, then test it. Mark each task completed with a substantive message and passing test or commit evidence.” The whole list goes in on every call; Kata validates each `completed` item against its closing rules and refuses one without that message and evidence.

The plugin closes the automatic parent only when the session is archived or deleted: do that once both tasks are completed, in the TUI or with `opencode session delete <id> --standalone` (`opencode session list --standalone` shows the id). For a run without the TUI, `opencode run --standalone --auto "<prompt>"` works the same way; `--auto` skips permission prompts, so use it only in this exercise folder. Then inspect the closed children and automatic parent with `kata list --status all`.

## Claude Code

Install `kata-cc` as the [installation guide](../how-to/install.md#claude-code) shows, then install Kata's hook, which Claude Code needs for the contract unless the plugin's `contract` option is on:

```sh
kata agent-hook install claude --local
```

`--local` installs into the exercise folder; `kata agent setup claude`, the command for everyday use, installs at user scope, into your own Claude Code configuration. Start Claude Code in the exercise folder and run `/kata status`: it shows the Kata and Claude Code versions and `kata hook (project)` after a `--local` install, or `kata hook (user)` if you already installed it for your user; `none — run <command>` means the hook step did not take. Ask: “Use todo to plan two tasks: implement a small function, then test it. Complete each task with a substantive message and passing test or commit evidence. Let the plugin close the automatic parent.” The plugin's `todo` replaces Claude Code's task tools.

Inspect the closed children and automatic parent with `kata list --status all`.

## Finish

Exit the harness, then run `kata daemon stop` with the same throwaway `KATA_HOME`. Keep or remove the exercise directory when you no longer need the records.
