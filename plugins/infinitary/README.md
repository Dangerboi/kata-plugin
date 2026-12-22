# Infinitary mirror

A Node program that copies Infinitary's tasks into Kata: each task becomes an issue with the same parent and waits, claimed for its crewmate, and closed with its merged pull request or result. It runs beside Infinitary, not inside it, and only reads from it.

From a checkout of this repository, in your own terminal:

```sh
node plugins/infinitary/mirror.mjs
```

It needs `kata` and Infinitary's `infinitary-axi` on `PATH`. Setup, project choice and closing rules are in the [reference](../../docs/reference/infinitary.md). An earlier build ran against the real `infinitary-axi` and Infinitary's core at c6e78e76, with no app window and no crewmate.
