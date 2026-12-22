#!/bin/sh
# Prints the mode a test slice's pass is recorded under. A push runs every test file of its slice. Any other event counts as
# full only when tests/run.ts wrote that word: a missing or odd selection file means affected, which main does not accept.
if [ "${GITHUB_EVENT_NAME:-}" = push ] || [ "$(cat "${KATA_TEST_SELECTION_FILE:-}" 2>/dev/null)" = full ]; then
	echo full
else
	echo affected
fi
