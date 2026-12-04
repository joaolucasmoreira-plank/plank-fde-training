#!/bin/bash
# PostToolUse hook for Edit|Write: format the file Claude just edited with
# Prettier. Exit code 2 shows stderr to Claude, so a failure is reported
# instead of leaving the file silently unformatted. The edit itself stands.

if ! command -v jq >/dev/null; then
  echo "Format hook: jq is not installed, so the edited file was not formatted." >&2
  exit 2
fi

file=$(jq -r '.tool_input.file_path // empty')

# Only format files inside this project.
case "$file" in
  "$CLAUDE_PROJECT_DIR"/*) ;;
  *) exit 0 ;;
esac

cd "$CLAUDE_PROJECT_DIR" || exit 2

# --ignore-unknown skips file types Prettier can't format, without an error.
if ! output=$(pnpm exec prettier --write --ignore-unknown --log-level warn "$file" 2>&1); then
  echo "Format hook: Prettier could not format $file:" >&2
  echo "$output" >&2
  exit 2
fi
