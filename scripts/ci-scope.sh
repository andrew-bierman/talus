#!/usr/bin/env bash
# Decide inside a CI job whether a pull request can affect that job.
# Usage: scripts/ci-scope.sh server|android|ios-swift|ios-contracts
#
# Prints run=true or run=false and a one-line reason, and appends the run= line
# to $GITHUB_OUTPUT when that is set. It fails open: only a pull request whose
# every changed file is known not to matter to the scope gets run=false, so a
# new path, an unknown scope or a missing diff runs the job.
#
# Changed files come from the pull request's merge commit against its base,
# which needs a checkout with fetch-depth 2. CI_SCOPE_FILES (one path per line)
# replaces them in tests.
set -uo pipefail

scope="${1:-}"

finish() { # true or false, then the reason
  printf 'run=%s\n%s\n' "$1" "scope '$scope': $2"
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    # Without this line the later steps would be skipped and the job would pass.
    printf 'run=%s\n' "$1" >> "$GITHUB_OUTPUT" || exit 1
  fi
  exit 0
}

changed_files() {
  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)" || return 1
  # In a container job the checkout belongs to another user, and git refuses it
  # unless it is named as safe.
  local git=(git -C "$root" -c "safe.directory=$root" -c core.quotePath=false)
  # On anything but a merge commit, HEAD^1 is not the base of the pull request.
  "${git[@]}" rev-parse --quiet --verify 'HEAD^2^{commit}' > /dev/null || return 1
  # With rename detection only the new path would be listed.
  "${git[@]}" diff --name-only --no-renames 'HEAD^1' HEAD
}

irrelevant() { # path
  case "$1" in
    .github/*) return 1 ;;
    # The Swift and Kotlin LineFollower tests read tests/fixtures/follow-cases.json.
    tests/fixtures/*) return 1 ;;
  esac
  case "$scope:$1" in
    server:apps/ios/* | server:apps/android/*) return 0 ;;
    android:apps/ios/*) return 0 ;;
    ios-swift:apps/android/*) return 0 ;;
    # verify-contracts.ts fails when this file is missing.
    ios-contracts:apps/ios/STORE.md) return 1 ;;
  esac
  case "$1" in
    docs/* | *.md) return 0 ;;
  esac
  return 1
}

case "$scope" in
  server | android | ios-swift | ios-contracts) ;;
  *) finish true "unknown scope" ;;
esac

if [ "${GITHUB_EVENT_NAME:-}" != pull_request ]; then
  finish true "not a pull request"
fi

if [ "${CI_SCOPE_FILES+set}" = set ]; then
  files="$CI_SCOPE_FILES"
else
  files="$(changed_files)" || finish true "the changed files could not be computed"
fi

count=0
while IFS= read -r file; do
  [ -n "$file" ] || continue
  count=$((count + 1))
  irrelevant "$file" || finish true "$file can affect this job"
done <<< "$files"

[ "$count" -gt 0 ] || finish true "no changed files were listed"
finish false "none of the $count changed files can affect this job"
