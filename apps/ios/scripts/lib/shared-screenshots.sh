# shellcheck shell=bash
# Sourced by the screenshot scripts. Prints the scripts/ directory of the shared
# App Store screenshot framer and checker in andrew-bierman/.github, keeping a
# shallow clone under ~/.cache/asc-screenshots/shared.
#
#   ASC_SHARED_SCRIPTS  use this directory as is (no fetch)
#   ASC_SHARED_REF      branch to fetch (default: main)
shared_screenshot_scripts() {
  if [[ -n "${ASC_SHARED_SCRIPTS:-}" ]]; then
    echo "${ASC_SHARED_SCRIPTS}"
    return 0
  fi
  local ref="${ASC_SHARED_REF:-main}"
  local dir="${XDG_CACHE_HOME:-$HOME/.cache}/asc-screenshots/shared"
  local lock="${dir}.lock"
  local url="https://github.com/andrew-bierman/.github"
  mkdir -p "$(dirname "${dir}")"
  while ! mkdir "${lock}" 2>/dev/null; do
    sleep 0.2
  done
  trap 'rmdir "'"${lock}"'" 2>/dev/null || true' RETURN
  if [[ -d "${dir}/.git" ]]; then
    if git -C "${dir}" fetch -q --depth 1 origin "${ref}" >&2; then
      git -C "${dir}" checkout -q -f --detach FETCH_HEAD >&2 || return 1
    else
      echo "WARNING: could not update ${dir}; using the copy already there." >&2
    fi
  else
    git clone -q --depth 1 --branch "${ref}" "${url}" "${dir}" >&2 || return 1
  fi
  if [[ ! -f "${dir}/scripts/frame_screenshots.sh" ]]; then
    echo "ERROR: ${dir} (${ref}) has no scripts/frame_screenshots.sh." >&2
    return 1
  fi
  echo "${dir}/scripts"
}
