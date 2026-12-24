# kata-hermes

A plugin for Hermes Agent, built on the shared Kata core. A thin Python shim forwards Hermes's plugin hooks to a Node sidecar (`sidecar.mjs`), one per Hermes process, which mirrors the session into Kata: the contract, plan and inbox reach the lead's prompt only when they changed, and the session's end settles its Kata work.

Install with `hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable` in each profile that should track work, with Node 22 or later (`plugins.entries.kata.settings.node`, else the Node Hermes installed, else `node` on `PATH`). The sidecar keeps its state in the profile's `plugin-data/kata` folder.
