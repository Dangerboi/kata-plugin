---
type: Explanation
title: How Kata tool discovery and delegate attribution fit together
description: How to keep host filters in sync and when a new Kata tool can inherit delegate attribution automatically.
generated: { by: codex/gpt-6, at: "2026-12-24T03:33:00Z" }
---

# Roadmap for simplifying Kata tool integration

Kata already serves the tools. If Kata ships a new read tomorrow, an agent can call it once its host loads it. The plugin needs to recognize a call when it adds a delegate’s name, learns a reference or binds a plan. Those are different jobs.

Take `kata_edit`. Today the name appears in [core routing](../../core/mcp.ts), both [Codex hook matchers](../../plugins/codex/hooks/hooks.json), the [runtime guard](../../plugins/codex/src/codex-runtime.ts) and the [shell fallback](../../plugins/codex/src/run.sh). Miss the matcher and the hook never sees the call. Miss the fallback and a delegate can take a different path when Bun is unavailable.

## Proposed sequence

1. **Generate the filters.** Keep one description of the existing 21 recognized names and 17 candidate writes. Generate the fixed lists and check them against independent examples. Start here even if Kata makes no changes.
2. **Check the release against Kata.** Compare that description with the schemas a real, isolated Kata server lists after loading the relevant sections. Use the existing schema wherever possible. Test direct notification clears and the oh-my-pi shell form separately. Keep their behavior unchanged until an integration test and the connected server establish support. Make a changed schema visible during release checks.
3. **Defer live attribution until the host exposes enough information.** Pi and oh-my-pi currently give the shared adapter a name and parameters. Require a reliable server binding and current evidence of support. If the host drops that information, keep the fixed policy or leave unsupported calls alone. Codex needs the matcher packaged before the hook runs.
4. **Publish the result per host.** Distinguish calling a tool, adding a teammate and understanding the result. Keep explicit adapters for claims, closes and other operations that affect the plan.

## What the release check can tell us

On a fresh workspace-bound Kata 0.28.0 server, the issue mutation, issue lifecycle and coordination loaders returned 10, 8 and 6 names. Joining those names to `tools/list` and selecting tools with `readOnlyHint: false` and an optional string-compatible `teammate` matched all 17 candidate writes exactly. The field can also be a read filter elsewhere. Run this comparison on the pinned release and each candidate before upgrading. Review additions and removals before changing the policy.

## What stays put

Kata decides whether a write or close succeeds. Host plugins still translate native lists, observe delegates and handle host deadlines. A display name cannot grant access. An unfamiliar result cannot close a step. A failed write must never be replayed to discover what a server supports.

The first release should leave [today’s behavior and limits](limits.md) intact. A future release earns the automatic attribution claim only when the same plugin package passes the new-tool test against a changed server. Fixed hosts still need a reviewed policy change and a package release. No one should need to edit each host list by hand.

See the [implementation plan and design](https://gist.github.com/salmonumbrella/719901c5abaa6be3bb0f820040d4986b) and the [upstream discovery contract request](https://github.com/kenn-io/kata/issues/2200).
