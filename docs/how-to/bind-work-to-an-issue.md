# Bind work to an issue

Two ways to bind an existing open issue to a session:

- Set `KATA_REF=example#abcd` before launching the harness. Use a qualified ref when projects could be ambiguous. This is an explicit parent: the plugin never closes it automatically.
- Run `kata claim example#abcd` on its own, from the lead session's shell. The plugin binds it only when the command's success proves the claim:
  - `cd repo && kata claim example#abcd` binds.
  - `kata claim example#abcd; next` binds nothing.
  - `kata claim example#abcd | tee log` binds nothing.

A claim binds only the session's first plan, and `KATA_REF` takes precedence. Which shell shapes bind, what a claim does to attention and expiry, and what happens without a binding: see [Claim detection](../reference/oh-my-pi.md#claim-detection).
