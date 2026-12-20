#!/bin/sh
# Stream a zstd archive into a filter. The archive's own status is part of
# the result: a short read must fail even when the filter exits 0.
#
# Usage: talus_zstd_filter <archive> <dest> <filter> [filter-args...]
# The filter reads decompressed bytes on stdin. Its stdout is <dest>.

talus_zstd_filter() {
  _archive=$1
  _dest=$2
  shift 2
  _fifo=$(dirname "$_dest")/zstd.fifo
  rm -f "$_fifo"
  mkfifo "$_fifo"
  "$@" < "$_fifo" > "$_dest" &
  _fpid=$!
  _z_status=0
  zstd -dc "$_archive" > "$_fifo" || _z_status=$?
  _filter_status=0
  wait "$_fpid" || _filter_status=$?
  rm -f "$_fifo"
  if [ "$_z_status" -ne 0 ] || [ "$_filter_status" -ne 0 ]; then
    echo "Compressed archive could not be read completely: $_archive (zstd $_z_status, filter $_filter_status)" >&2
    return 1
  fi
}
