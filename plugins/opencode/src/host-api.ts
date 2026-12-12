import type { Plugin } from "@opencode/plugin";
import type { CommandEditor } from "@opencode/plugin/promise/command";
import type { SessionContext } from "@opencode/plugin/promise/session";
import type { ToolEditor } from "@opencode/plugin/promise/tool";

// OpenCode's plugin API as the published `@opencode/plugin` types have it (the root devDependency pins the minimum OpenCode).
// Type-only: nothing here is loaded at runtime, so the plugin package takes no dependency on it. The tool-hook event types are
// derived because 2.2.7 does not export them.
export type { CommandEditor, ToolEditor };
export type HostContext = Plugin.Context;
export type ContextEvent = SessionContext;

type ToolHookEvent = Parameters<Parameters<HostContext["tool"]["hook"]>[1]>[0];
export type BeforeEvent = Exclude<ToolHookEvent, { status: unknown }>;
export type AfterEvent = Extract<ToolHookEvent, { status: unknown }>;

export type HostEvent = ReturnType<HostContext["event"]["subscribe"]> extends AsyncIterable<infer E> ? E : never;
export type HostEventType = HostEvent["type"];

// The TUI half of the plugin API (`@opencode/plugin/tui`); its optional peers (`@opentui/*`, `solid-js`) are not installed, so the types that name them are `any` here.
import type { Plugin as TuiPlugin } from "@opencode/plugin/tui";
export type TuiContext = TuiPlugin.Context;
