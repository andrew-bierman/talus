#!/usr/bin/env bash
# Offline checks for scripts/ci-scope.sh: each scope skips only the paths that
# cannot affect it, everything uncertain runs, and the changed files are read
# from a pull request's merge commit in a scratch repository.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib/tmpdir.sh
. "$script_dir/lib/tmpdir.sh"
tmp_base="$(talus_select_tmp_base 65536 0 "$(dirname "$script_dir")")"
scratch="$(mktemp -d "$tmp_base/talus-ci-scope-test.XXXXXX")"
trap 'rm -rf -- "$scratch"' EXIT

fail() {
  echo "ci-scope.test.sh: $1" >&2
  exit 1
}

# This test runs in CI, so the runner's own values must not reach the script.
unset CI_SCOPE_FILES GITHUB_EVENT_NAME GITHUB_OUTPUT

check() { # description, wanted value, then the command
  local label="$1" want="$2" out
  shift 2
  : > "$scratch/output"
  out="$(GITHUB_OUTPUT="$scratch/output" "$@")" || fail "$label: the script failed"
  [ "$(sed -n 1p <<< "$out")" = "run=$want" ] || fail "$label: want run=$want, got: $out"
  [ -n "$(sed -n 2p <<< "$out")" ] || fail "$label: no reason was printed"
  [ "$(cat "$scratch/output")" = "run=$want" ] ||
    fail "$label: want run=$want in GITHUB_OUTPUT, got: $(cat "$scratch/output")"
}

expect() { # wanted value, scope, changed files, event (default pull_request)
  check "$2 with [$3] on '${4-pull_request}'" "$1" \
    env CI_SCOPE_FILES="$3" GITHUB_EVENT_NAME="${4-pull_request}" bash "$script_dir/ci-scope.sh" "$2"
}

expect_scopes() { # changed files, then the values for server, android, ios-swift and ios-contracts
  expect "$2" server "$1"
  expect "$3" android "$1"
  expect "$4" ios-swift "$1"
  expect "$5" ios-contracts "$1"
}

ios=apps/ios/Sources/TalusApp/TalusApp.swift
android=apps/android/app/src/main/java/dev/talus/mobile/MainActivity.kt

#                                              server android ios-swift ios-contracts
expect_scopes "$ios"                           false  false   true      true
expect_scopes "$android"                       false  true    false     true
expect_scopes "$ios"$'\n'"$android"            false  true    true      true
expect_scopes docs/stack.md                    false  false   false     false
expect_scopes docs/assets/explorer.png         false  false   false     false
expect_scopes README.md                        false  false   false     false
expect_scopes apps/web/src/features/NOTES.md   false  false   false     false
expect_scopes apps/ios/README.md               false  false   false     false
expect_scopes "docs/field notes/day one.txt"   false  false   false     false
expect_scopes "apps/ios/App Host/Info.plist"   false  false   true      true

# One relevant file is enough, wherever it is in the list.
expect_scopes docs/stack.md$'\n'internal/server/server.go   true true true true
expect_scopes internal/server/server.go$'\n'docs/stack.md   true true true true
expect_scopes "$ios"$'\n'docs/stack.md                      false false true true

# Shared inputs, and paths that only look like an irrelevant one.
expect_scopes internal/server/server.go          true true true true
expect_scopes tests/e2e/harness.ts               true true true true
expect_scopes tests/fixtures/follow-cases.json   true true true true
expect_scopes tests/fixtures/README.md           true true true true
expect_scopes scripts/ci-scope.sh                true true true true
expect_scopes "internal/my server/a b.go"        true true true true
expect_scopes apps/new-client/main.ts            true true true true
expect_scopes apps/ios-tools/main.ts             true true true true
expect_scopes docs.go                            true true true true
expect_scopes internal/docs/embed.go             true true true true
expect_scopes internal/notes.md.go               true true true true

# A change under .github/ runs everything, Markdown included.
expect_scopes .github/workflows/checks.yaml                        true true true true
expect_scopes .github/PULL_REQUEST_TEMPLATE.md                     true true true true
expect_scopes docs/stack.md$'\n'.github/workflows/native.yaml      true true true true

# verify-contracts.ts needs this Markdown file to exist.
expect_scopes apps/ios/STORE.md   false false false true

# Nothing to go on: run.
expect_scopes ""          true true true true
expect_scopes $'\n\n'     true true true true
expect true everything docs/stack.md
expect true "" docs/stack.md
for scope in server android ios-swift ios-contracts; do
  for event in push workflow_dispatch pull_request_target ""; do
    expect true "$scope" docs/stack.md "$event"
  done
done

# Without GITHUB_OUTPUT, as in a local run, the decision is only printed.
out="$(CI_SCOPE_FILES=docs/stack.md GITHUB_EVENT_NAME=pull_request bash "$script_dir/ci-scope.sh" server)" ||
  fail "the script failed without GITHUB_OUTPUT"
[ "$(sed -n 1p <<< "$out")" = run=false ] || fail "without GITHUB_OUTPUT: want run=false, got: $out"

# An output that cannot be written must fail the step. The later steps would
# otherwise see no value, and the job would pass without running anything.
if CI_SCOPE_FILES=internal/server/server.go GITHUB_EVENT_NAME=pull_request \
  GITHUB_OUTPUT="$scratch/missing/output" bash "$script_dir/ci-scope.sh" server > /dev/null 2>&1; then
  fail "an unwritable GITHUB_OUTPUT was ignored"
fi

# The changed files of a real merge commit, in a path that contains a space.
repo="$scratch/pull request"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
repo_git() {
  git -C "$repo" -c user.name=Test -c user.email=test@example.org -c commit.gpgsign=false "$@"
}
expect_repo() { # description, wanted value, scope
  check "$1 ($3)" "$2" env GITHUB_EVENT_NAME=pull_request bash "$repo/scripts/ci-scope.sh" "$3"
}
start_pr() { # branch, from the first commit
  repo_git checkout -q -b "$1" base
}
merge_pr() { # branch; leaves HEAD on a merge commit like refs/pull/N/merge
  repo_git add -A
  repo_git commit -qm "$1"
  repo_git checkout -q --detach main
  repo_git merge -q --no-ff -m "merge $1" "$1"
}

mkdir -p "$repo/scripts" "$repo/internal" "$repo/apps/ios" "$repo/docs"
cp "$script_dir/ci-scope.sh" "$repo/scripts/"
printf 'package internal\n\n// A file that a pull request moves.\n' > "$repo/internal/move.go"
# Stays in internal/, so git does not read the move below as a directory rename.
echo 'package internal' > "$repo/internal/keep.go"
echo one > "$repo/apps/ios/App.swift"
echo one > "$repo/docs/guide.txt"
git init -q -b main "$repo"
repo_git add -A
repo_git commit -qm base
repo_git tag base

# main moves on after the pull requests branch. That is not part of their diff.
echo 'package internal' > "$repo/internal/later.go"
repo_git add -A
repo_git commit -qm later

# A plain commit's first parent is not a pull request's base, so a last commit
# that only touches docs/ says nothing about the rest of the pull request.
echo note > "$repo/docs/later.txt"
repo_git add -A
repo_git commit -qm note
expect_repo "a commit that is not a merge" true server

start_pr ios-only
echo two > "$repo/apps/ios/App.swift"
merge_pr ios-only
expect_repo "an iOS pull request" false server
expect_repo "an iOS pull request" false android
expect_repo "an iOS pull request" true ios-swift
expect_repo "an iOS pull request" true ios-contracts

# The workflows check out with depth 2. Depth 1 has no base to compare with.
repo_git branch pull-merge
for depth in 1 2; do
  git clone -q --depth "$depth" --branch pull-merge "file://$repo" "$scratch/depth$depth"
done
check "a checkout with depth 1" true \
  env GITHUB_EVENT_NAME=pull_request bash "$scratch/depth1/scripts/ci-scope.sh" server
check "a checkout with depth 2" false \
  env GITHUB_EVENT_NAME=pull_request bash "$scratch/depth2/scripts/ci-scope.sh" server

start_pr accented
echo note > "$repo/docs/Téléphone.txt"
merge_pr accented
expect_repo "a path that git would quote" false server

# The old path of a move counts, although the new one is in docs/.
start_pr move
repo_git mv internal/move.go docs/move.go
merge_pr move
expect_repo "a source file moved into docs" true server

rm -rf "$repo/.git"
export GIT_CEILING_DIRECTORIES="$scratch"
expect_repo "a directory without git history" true server

echo "ci-scope.test.sh: all checks passed"
