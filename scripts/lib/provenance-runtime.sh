#!/bin/sh
# POSIX helper for folding measured preparation runtime into a dataset receipt.
#
# Usage (after sourcing):
#   talus_merge_provenance_runtime <provenance.json> <metrics.json>
#
# A dataset recipe (scripts/terrain.sh, scripts/naip.sh) writes the static
# receipt: vintage, datum, rights, and input and output bytes. The runtime
# receipt (wall time, bytes received, peak anonymous memory, peak scratch) is
# measured around that recipe by scripts/prep-metrics.sh. Merging them keeps
# one machine-readable file per dataset that records every field a field
# pilot sign-off needs.
#
# A missing receipt or metrics file is a no-op, so callers that measure a
# recipe without a provenance file are unaffected.

talus_merge_provenance_runtime() {
  _pr_provenance=$1
  _pr_metrics=$2
  [ -f "$_pr_provenance" ] || return 0
  [ -f "$_pr_metrics" ] || return 0
  command -v jq >/dev/null 2>&1 || return 0

  _pr_tmp="$_pr_provenance.merge.$$"
  trap 'rm -f -- "$_pr_tmp"' EXIT HUP INT TERM
  jq --slurpfile metrics "$_pr_metrics" '
    . + {
      runtime: {
        wallMs: $metrics[0].wallMs,
        networkRxBytes: $metrics[0].networkRxBytes,
        peakAnonMemoryBytes: $metrics[0].peakAnonMemoryBytes,
        peakScratchBytes: $metrics[0].peakScratchBytes,
        exitStatus: $metrics[0].exitStatus
      }
    }' "$_pr_provenance" > "$_pr_tmp"
  mv "$_pr_tmp" "$_pr_provenance"
  trap - EXIT HUP INT TERM
}
