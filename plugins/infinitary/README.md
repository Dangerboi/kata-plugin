# Infinitary mirror

A Node program that copies Infinitary's tasks into Kata: each task becomes an issue with the same parent and waits, claimed for its crewmate, and closed with its merged pull request or result. It runs beside Infinitary, not inside it, and only reads from it.

From a checkout of this repository, in your own terminal:

```sh
node plugins/infinitary/mirror.mjs
```

It needs `kata` and Infinitary's `infinitary-axi` on `PATH`. Setup, project choice and closing rules are in the [reference](../../docs/reference/infinitary.md). It was written against the Infinitary source at c6e78e76 and has not been run against the app.
