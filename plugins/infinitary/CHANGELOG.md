# Changelog

## [Unreleased]

### Added

#### Plans

- `node plugins/infinitary/mirror.mjs` mirrors Infinitary's tasks into Kata: one issue per task, with its goal, parent and waits, claimed for its crewmate. Thanks to @salmonumbrella ([#715](https://github.com/Dangerboi/kata-plugin/issues/715)).
  - A finished task's issue closes with its merged pull requests, or else its result. A dropped task's issue closes as wontfix with the recorded reason.
  - A failed task, a finished one with neither a merged pull request nor a result, one carried on by another task with no merged pull request, one whose issue another Kata actor owns, and one whose close Kata refuses keep the issue open, with a comment and the `needs-review` label.
