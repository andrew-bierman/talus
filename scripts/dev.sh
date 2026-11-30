#!/bin/sh
set -eu

exec ./talus serve -listen "127.0.0.1:${PORT:-8090}" -library "${TALUS_DATA:-./library}"
