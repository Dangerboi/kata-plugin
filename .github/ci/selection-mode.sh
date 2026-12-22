#!/bin/sh
# Prints the mode a test slice's pass is recorded under. A push runs every test file of its slice. A pull request counts as
# full only when tests/run.ts wrote that word: a missing or odd selection file means affected, which main does not accept.
if [ "${GITHUB_EVENT_NAME:-}" = pull_request ] && [ "$(cat "${KATA_TEST_SELECTION_FILE:-}" 2>/dev/null)" != full ]; then
	echo affected
else
	echo full
fi
