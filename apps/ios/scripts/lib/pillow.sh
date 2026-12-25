# shellcheck shell=bash
# Sourced by the screenshot scripts. Prints a Python that can import Pillow,
# creating a virtualenv under the given directory when the system one cannot.
ensure_pillow_python() {
  local venv="$1/venv"
  if python3 -c "import PIL" >/dev/null 2>&1; then
    echo "python3"
    return 0
  fi
  if [[ ! -x "$venv/bin/python" ]]; then
    echo "Creating Python venv at $venv..." >&2
    python3 -m venv "$venv" >&2 || return 1
  fi
  if ! "$venv/bin/python" -c "import PIL" >/dev/null 2>&1; then
    echo "Installing Pillow into $venv..." >&2
    PIP_CACHE_DIR="$1/pip-cache" "$venv/bin/python" -m pip install --quiet pillow >&2 || return 1
  fi
  echo "$venv/bin/python"
}
