#!/bin/sh
# Runs a plugin script (`hook` or `status`) with Bun 1.4 or later, which Codex's hook PATH may not hold.
# Without a usable Bun it answers the hook in Codex's own terms instead of dying unseen.
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
script=$1
shift

found=
for dir in "${BUN_INSTALL:+$BUN_INSTALL/bin}" "${HOME:+$HOME/.bun/bin}" /opt/homebrew/bin /usr/local/bin; do
  if [ -n "$dir" ] && [ -x "$dir/bun" ]; then found=$dir/bun; break; fi
done
if command -v bun >/dev/null 2>&1; then found=$(command -v bun); fi

version=
if [ -n "$found" ]; then
  version=$("$found" --version 2>/dev/null | sed -n '1s/^\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\).*/\1/p')
  major=${version%%.*}
  rest=${version#*.}
  minor=${rest%%.*}
  if [ -n "$version" ] && { [ "$major" -gt 1 ] || { [ "$major" -eq 1 ] && [ "$minor" -ge 4 ]; }; }; then
    exec "$found" "$root/scripts/$script.ts" "$@"
  fi
fi

if [ -n "$version" ]; then seen="found $version"; else seen="not found"; fi

if [ "$script" = status ]; then
  printf '%s\n' "kata-codex needs Bun 1.4 or later ($seen): install it from https://bun.sh."
  exit 0
fi

input=$(cat)
field() { printf '%s' "$input" | sed -n "s/.*\"$1\" *: *\"\([^\"]*\)\".*/\1/p" | sed -n '1p'; }
event=$(field hook_event_name)
tool=$(field tool_name)
agent=$(field agent_id)
deny() { printf '%s' "{\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"$1\"}}"; }
case "$event" in
  SessionStart)
    printf '%s' "{\"systemMessage\":\"kata-codex needs Bun 1.4 or later ($seen): install it from https://bun.sh. Kata plan and delegate tracking is off.\"}"
    ;;
  PreToolUse)
    case "$tool" in
      Bash|apply_patch|update_plan)
        deny "kata-codex needs Bun 1.4 or later ($seen), so its Kata guards cannot run. Every Bash, apply_patch and update_plan call is blocked until Bun is installed (https://bun.sh) and on the PATH Codex gives hooks."
        ;;
      *kata_create|*kata_comment|*kata_notify|*kata_close|*kata_claim)
        # A subagent's Kata write goes under its own teammate, which only the hook can add; the lead's call runs as it is.
        if [ -n "$agent" ]; then
          deny "kata-codex needs Bun 1.4 or later ($seen), so it cannot put your Kata call under your own teammate. Kata calls of subagents are blocked until Bun is installed (https://bun.sh) and on the PATH Codex gives hooks."
        fi
        ;;
    esac
    ;;
esac
exit 0
