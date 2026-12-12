/** What a `kata` call does, read from its words: the verb, the issue it names and, for `meta` and `label`, the action (`set`, `unset`, `add`), the key or label and, for `meta`, the value written. A test's race hook asks this instead of indexing the argv. */
export function callOf(args: string[]) {
  const [verb, ...rest] = args, words = rest.filter(word => !word.startsWith("--"));
  return verb === "meta" || verb === "label" ? { verb, action: words[0], ref: words[1], key: words[2], value: words[3] } : { verb, action: undefined, ref: words[0], key: undefined, value: undefined };
}

/** The `kata agent-hook attention-native` calls among `calls`: the mode (`start`, `end`), the session and the issue the marker is for. */
export const attentionCalls = (calls: string[][]) => calls.flatMap(args => {
  if (args[0] !== "agent-hook" || args[1] !== "attention-native") return [];
  const after = (flag: string) => args[args.indexOf(flag) + 1]!;
  return [{ mode: args[3]!, session: after("--session"), ref: after("--ref") }];
});
