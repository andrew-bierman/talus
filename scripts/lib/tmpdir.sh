#!/bin/sh
# POSIX helper for selecting a writable, disk-backed temporary directory base
# without using RAM-backed /tmp.
#
# Usage (after sourcing):
#   TMP_BASE="$(talus_select_tmp_base [min_kib] [max_len] [repo_root])"
#
# Defaults:
#   min_kib   = 524288 (512 MiB)
#   max_len   = 52     (preserves room for Linux 108-byte UNIX sun_path sockets)
#   repo_root = ${REPO_ROOT:-}
#
# Candidate order:
#   1. ${TMPDIR:-}                         (skipped if /tmp or /tmp/*)
#   2. ${XDG_CACHE_HOME:-}                 (skipped if /tmp or /tmp/*)
#   3. ${HOME:+$HOME/.cache}               (skipped if /tmp or /tmp/*)
#   4. ${repo_root:+$repo_root/.local-tmp} (skipped if /tmp or /tmp/*)
# Any candidate on a tmpfs or ramfs mount is skipped too, whatever its path.

talus_select_tmp_base() {
  _tt_min_kib="${1:-524288}"
  _tt_max_len="${2:-52}"
  _tt_repo_root="${3:-${REPO_ROOT:-}}"

  _tt_c1="${TMPDIR:-}"
  _tt_c2="${XDG_CACHE_HOME:-}"
  _tt_c3=""
  if [ -n "${HOME:-}" ]; then
    _tt_c3="$HOME/.cache"
  fi
  _tt_c4=""
  if [ -n "$_tt_repo_root" ]; then
    _tt_c4="$_tt_repo_root/.local-tmp"
  fi

  for _tt_cand in "$_tt_c1" "$_tt_c2" "$_tt_c3" "$_tt_c4"; do
    [ -n "$_tt_cand" ] || continue
    while [ "$_tt_cand" != "/" ] && [ "${_tt_cand%/}" != "$_tt_cand" ]; do
      _tt_cand="${_tt_cand%/}"
    done
    case "$_tt_cand" in
      /tmp|/tmp/*|//tmp|//tmp/*) continue ;;
    esac
    if [ "$_tt_max_len" -gt 0 ] && [ "${#_tt_cand}" -gt "$_tt_max_len" ]; then
      continue
    fi
    mkdir -p "$_tt_cand" 2>/dev/null || continue
    [ -d "$_tt_cand" ] && [ -w "$_tt_cand" ] || continue
    # RAM-backed mounts other than /tmp (/dev/shm, /run/user/*, a symlink to /tmp).
    _tt_df="$(df -Pk "$_tt_cand" 2>/dev/null | awk 'NR==2 {print $1, $4}')"
    case "$_tt_df" in
      tmpfs\ *|ramfs\ *) continue ;;
    esac
    _tt_avail="${_tt_df##* }"
    case "$_tt_avail" in
      ''|*[!0-9]*) _tt_avail=0 ;;
    esac
    if [ "$_tt_avail" -lt "$_tt_min_kib" ]; then
      continue
    fi
    printf '%s\n' "$_tt_cand"
    return 0
  done

  echo "FAIL: No writable non-/tmp scratch directory found (>= ${_tt_min_kib} KiB free, path <= ${_tt_max_len} chars)." >&2
  echo "Set TMPDIR to a short writable disk-backed path (for example ~/.cache/talus/tmp) and retry." >&2
  return 1
}
