import { createKataCore } from "../../core/kata-core";
import { memoryDelegateStore } from "./kata-fixture";
import { NATIVE_WORDING, type ToolWording } from "../../core/wording";
import { nodePlatform } from "../../core/node-host";
import { testSettings } from "./core-settings";

type CoreHost = Parameters<typeof createKataCore>[0];

/**
 * The core as omp builds it (plugins/oh-my-pi/src/kata.ts): its todo list is mirrored into Kata, no task starts on its own, the
 * wording is omp's native `todo` and its delegates' run state is observed. For a test that drives the core directly where the
 * fake omp host would stand in the way (two mirrors of one session, a queue the adapter's one-at-a-time backend never builds).
 * `exec` answers every Kata call; `entries` receives what the core saves to the session.
 */
export function ompCore(parts: { exec: CoreHost["exec"]; entries: any[]; executable: string; delegateStore?: CoreHost["delegateStore"]; wholeList?: true; wording?: ToolWording; variables?: Record<string, string> }) {
  return createKataCore({
    platform: nodePlatform,
    appendEntry: (customType, data) => parts.entries.push({ type: "custom", customType, data }),
    exec: parts.exec,
    delegateStore: parts.delegateStore ?? memoryDelegateStore(),
  }, { settings: testSettings(parts.executable, parts.variables), mirror: true, wholeList: parts.wholeList, autoStart: false, wording: parts.wording ?? NATIVE_WORDING, delegateHost: { observes: true }, prefetch: true });
}
