# `@dangerboi/kata-dsh`

Native Kata integration for the official DeepSeek Harness (Cordis). Install it
in each dsh profile:

```sh
dsh plugin --profile <profile> add @dangerboi/kata-dsh
```

Enable the `kata` row in `cordis.patch.yml` and keep `tool-todo` enabled. The
plugin gates the native `todo_write` call, so dsh keeps its `todo/write` event
and `todos` projection. New and changed items are mirrored to Kata; completion
is refused until the Kata issue is closed with evidence. Subagent start/end,
attention, inbox polling, contract text, commands, and the ref guard use the
same `KATA_*` settings as the other adapters. Configure `defaultProject`,
`author`, `teammate`, `refGuard`, `contract`, and `liveInbox` in the plugin row
or through environment variables.
