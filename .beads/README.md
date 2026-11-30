# Talus Beads Tracker (`.beads/`)

Talus tracks agent-friendly dependency state in `.beads/` alongside the checkbox source of truth in [`../ROADMAP.md`](../ROADMAP.md) and GitHub Issues (`andrew-bierman/fieldlibrary` [#1](https://github.com/andrew-bierman/fieldlibrary/issues/1), [#2](https://github.com/andrew-bierman/fieldlibrary/issues/2), [#3](https://github.com/andrew-bierman/fieldlibrary/issues/3), [#5](https://github.com/andrew-bierman/fieldlibrary/issues/5)).

Binary Dolt storage (`embeddeddolt/`) is gitignored so binary artifacts never enter Git. The exported issue graph lives in `.beads/issues.jsonl` and hydrates cleanly on any fresh clone or worktree.

## Quickstart

```sh
# Hydrate local embedded Dolt store from git-tracked .beads/issues.jsonl
bd bootstrap --yes

# Inspect full epic + FL-01..FL-11 hierarchy (including closed verified slices)
bd list --all

# Inspect unblocked open work
bd ready

# Update status and re-export JSONL after landing a slice
bd close talus-03 --reason "Verified in <commit>"
bd export -o .beads/issues.jsonl
```

> **Git worktree note**: By default `bd` discovers `.beads/` via the main repository's common git directory. To run against an isolated worktree `.beads/` before merging, set `BEADS_DIR="$PWD/.beads"`.
