#!/bin/sh
# One CI leg per hosted job. A leg that passed for a tree under a CI definition is recorded as the remote ref
#   refs/ci/ok/<definition>/<tree>/<leg>
# and the same leg on the same tree and definition then ends green without running, unless the job was re-run by hand
# (the workflows then skip the lookup). The ref points at an empty commit dated
# when the pass was recorded, not at the tested commit: prune ages a pass from then, and GitHub can refuse a GITHUB_TOKEN
# push of a commit whose workflow files match no branch tip (an old release tag).
#
#   leg.sh hit <leg>          writes hit=true|false to $GITHUB_OUTPUT (stdout when unset); always exits 0
#   leg.sh mark <leg> [mode]  records a pass; with CI_MODES, mode is full or affected (else exits 1)
#                             (a push that keeps failing only warns: a missing pass costs a re-run)
#   leg.sh prune              deletes the pass refs recorded over 30 days ago
#
# definition = sha256 of `git ls-files -s .github`; tree = the tree actually checked out (a pull request's merge commit).
# A leg that does not run every test on a pull request (CI_MODES set) is recorded as <leg>.full or <leg>.affected-<base>;
# a push to a branch hits only <leg>.full, and a pull request also hits <leg>.affected-<its base> (CI_BASE_SHA).
set -eu

cmd=${1:-}
# A matrix shard such as 1/7 is named 1of7: a slash would nest the ref.
leg=$(printf %s "${2:-}" | sed 's,/,of,g')

tree=$(git rev-parse 'HEAD^{tree}')
short=$(printf %s "$tree" | cut -c1-10)
definition=$(git ls-files -s .github | sha256sum | cut -d' ' -f1)
prefix=refs/ci/ok/$definition/$tree

# Reads need no credentials on a public repository; a token, when the job has one, makes a private one work too.
auth() {
	if [ -n "${GITHUB_TOKEN:-}" ]; then
		printf 'AUTHORIZATION: basic %s' "$(printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\n')"
	fi
}
# Every call that reaches the remote runs under a wall-clock bound: git's own limits do not cover a connection or a TLS
# handshake that never completes, and the job would hang.
gitr() {
	if [ -n "${GITHUB_TOKEN:-}" ]; then
		timeout 60 git -c "http.extraheader=$(auth)" "$@"
	else
		timeout 60 git "$@"
	fi
}
# Sets found to the pass refs of this tree. Fails when the lookup does, which is not the same as finding none.
lookup() {
	listed=$(gitr ls-remote origin "$prefix/*") || return 1
	found=$(printf '%s\n' "$listed" | cut -f2)
}
has() {
	printf '%s\n' "$found" | grep -qxF "$prefix/$1"
}
# The refs a leg's pass can be read from in this event.
accepted() {
	if [ -z "${CI_MODES:-}" ]; then
		printf '%s\n' "$1"
	elif [ "${GITHUB_EVENT_NAME:-}" = pull_request ] && [ -n "${CI_BASE_SHA:-}" ]; then
		printf '%s\n' "$1.full" "$1.affected-$(printf %s "$CI_BASE_SHA" | cut -c1-10)"
	else
		printf '%s\n' "$1.full"
	fi
}
passed() {
	for ref in $(accepted "$1"); do
		if has "$ref"; then return 0; fi
	done
	return 1
}
# Points $ref at a new commit of the empty tree.
record() {
	empty=$(git mktree </dev/null) &&
		pass=$(GIT_AUTHOR_NAME='github-actions[bot]' GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com' \
			GIT_COMMITTER_NAME='github-actions[bot]' GIT_COMMITTER_EMAIL='41898282+github-actions[bot]@users.noreply.github.com' \
			git commit-tree -m 'CI pass' "$empty") &&
		gitr push --quiet --force "${GITHUB_SERVER_URL:-https://github.com}/$GITHUB_REPOSITORY.git" "$pass:$ref"
}

case "$cmd" in
hit)
	hit=false
	if lookup && passed "$leg"; then
		echo "CI pass found for tree $short, leg $leg: nothing to run."
		hit=true
	fi
	echo "hit=$hit" >>"${GITHUB_OUTPUT:-/dev/stdout}"
	;;
mark)
	ref=$prefix/$leg
	if [ -n "${CI_MODES:-}" ]; then
		# Only full lets a push to main skip a slice's tests, so nothing else may stand for it.
		case "${3:-}" in
		full) ref=$ref.full ;;
		affected) ref=$ref.affected-$(printf %s "${CI_BASE_SHA:?}" | cut -c1-10) ;;
		*)
			echo "::error::leg.sh mark: the mode is full or affected, got '${3:-}'; nothing recorded." >&2
			exit 1
			;;
		esac
	fi
	: "${GITHUB_REPOSITORY:?}"
	tries=1
	until record; do
		if [ "$tries" -ge 3 ]; then
			echo "::warning::Could not record $ref. The leg passed; without the record it runs again next time."
			exit 0
		fi
		sleep $((tries * 5))
		tries=$((tries + 1))
	done
	echo "Recorded $ref"
	;;
prune)
	# Only refs/ci/ok/ is fetched (commits without their trees), so no other ref can be listed for deletion.
	if [ -n "${GITHUB_TOKEN:-}" ]; then
		GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0=$(auth)
		export GIT_CONFIG_COUNT GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0
	fi
	# git fetch fails when a wildcard matches nothing.
	listed=$(timeout 60 git ls-remote origin 'refs/ci/ok/*')
	if [ -z "$listed" ]; then
		echo "No pass refs."
		exit 0
	fi
	timeout 300 git fetch --quiet --prune --no-tags --depth=1 --filter=tree:0 origin '+refs/ci/ok/*:refs/ci/ok/*'
	refs=$(git for-each-ref --format='%(committerdate:unix) %(objectname) %(refname)' refs/ci/ok/)
	# "<oid><tab><ref>", as ls-remote prints them, per pass recorded over 30 days ago.
	old=$(printf '%s\n' "$refs" | awk -v cutoff=$(($(date +%s) - 30 * 86400)) 'NF == 3 && $1 < cutoff { print $2 "\t" $3 }')
	deleted=0
	if [ -n "$old" ]; then
		# The lease deletes a ref only while it holds the pass read above, so one recorded again meanwhile stays. Each ref is
		# one argument, so xargs cannot part a lease from its deletion.
		printf '%s\n' "$old" | awk '{ print $2 ":" $1 }' | xargs -n 200 sh -c '
			for pass; do
				shift
				set -- "$@" "--force-with-lease=$pass" ":${pass%:*}"
			done
			timeout 300 git push --quiet origin "$@"' prune || true
		# A push fails for a ref that moved too: what fails the job is an old pass still there unchanged.
		left=$(timeout 60 git ls-remote origin 'refs/ci/ok/*')
		counts=$({ printf '%s\n' "$old"; echo; printf '%s\n' "$left"; } | awk '
			!NF { second = 1; next }
			!second { was[$2] = $1; gone++; next }
			$2 in was { gone--; if (was[$2] == $1) stuck++ }
			END { print gone + 0, stuck + 0 }')
		deleted=${counts% *}
		if [ "${counts#* }" != 0 ]; then
			echo "leg.sh: could not delete ${counts#* } old pass refs." >&2
			exit 1
		fi
	fi
	echo "Deleted $deleted of $(printf '%s' "$refs" | grep -c . || true) pass refs."
	;;
*)
	echo "usage: leg.sh hit <leg> | mark <leg> [mode] | prune" >&2
	exit 2
	;;
esac
