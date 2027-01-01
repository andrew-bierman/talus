#!/usr/bin/env bash
set -euo pipefail

# Reproducible App Store Connect / TestFlight archive & IPA export script for Talus iOS
# (bundle identifier: com.biermancollective.talus.app).
# Requires macOS with Xcode 26.5+ / 27.2+, XcodeGen, and DEVELOPMENT_TEAM set in the environment.
# Zero signing identities, team IDs, or API keys are stored in the repository.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IOS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

project_setting() {
  sed -n "s/^[[:space:]]*$1:[[:space:]]*[\"']\{0,1\}\([^\"'[:space:]]*\).*/\1/p" "${IOS_DIR}/project.yml" | head -n 1
}

usage() {
  cat <<EOF
Usage: DEVELOPMENT_TEAM=<APPLE_TEAM_ID> ./scripts/archive-testflight.sh [options]

Options:
  --platform <ios|macos|both>  Target Apple platform(s) to archive (default: ios)
  --archive-only Build signed Release .xcarchive without running -exportArchive
  --unsigned-archive
                 Archive without signing and let -exportArchive sign with the
                 cloud-managed distribution certificate. For CI: a signed archive
                 creates a new Apple Development certificate on every clean
                 machine until the account limit is reached. On macOS the app is
                 signed ad hoc with its entitlements so that export keeps them.
                 The App Store Connect key needs the Admin role.
  --upload       Export and upload directly to App Store Connect / TestFlight
  --dry-run      Validate prerequisites and print planned commands without archiving
  -h, --help     Show this help text

Environment variables:
  DEVELOPMENT_TEAM          Required Apple Developer 10-character Team ID (never committed)
  MARKETING_VERSION         Optional version override (default: $(project_setting MARKETING_VERSION) from project.yml)
  EXPECTED_VERSION          Stop before the export unless the archive holds this version
  CURRENT_PROJECT_VERSION   Optional build number override (default: $(project_setting CURRENT_PROJECT_VERSION) from project.yml)
  ENABLE_CARPLAY            1 builds the CarPlay scene and entitlement into TalusIOS (default: 0).
                            Apple must first grant com.apple.developer.carplay-driving-task
                            to the App ID. Cannot be combined with --unsigned-archive.
  TALUS_IOS_MAPLIBRE        Link MapLibre Native PMTiles XCFramework (default: 1)
  OUTPUT_DIR                Archive/IPA output folder (default: \$HOME/.cache/talus-ios-release)
  ASC_KEY_PATH              Optional App Store Connect .p8 key path for headless signing/upload
  ASC_KEY_ID                Optional App Store Connect Key ID (used with ASC_KEY_PATH)
  ASC_ISSUER_ID             Optional App Store Connect Issuer ID (used with ASC_KEY_PATH)
EOF
}

TARGET_PLATFORM="ios"
ARCHIVE_ONLY=0
UPLOAD_MODE=0
UNSIGNED_ARCHIVE=0
DRY_RUN=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --platform)
      TARGET_PLATFORM="${2:?--platform requires ios, macos, or both}"
      shift 2
      ;;
    --archive-only)
      ARCHIVE_ONLY=1
      shift
      ;;
    --unsigned-archive)
      UNSIGNED_ARCHIVE=1
      shift
      ;;
    --upload)
      UPLOAD_MODE=1
      shift
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

TEAM_ID="${DEVELOPMENT_TEAM:-}"
if [[ -z "${TEAM_ID}" ]]; then
  echo "ERROR: DEVELOPMENT_TEAM must be set to your 10-character Apple Developer Team ID." >&2
  exit 1
fi
if [[ ! "${TEAM_ID}" =~ ^[A-Z0-9]{10}$ ]]; then
  echo "ERROR: DEVELOPMENT_TEAM must match ^[A-Z0-9]{10}$." >&2
  exit 1
fi

case "${TARGET_PLATFORM}" in
  ios|macos|both) ;;
  *)
    echo "ERROR: --platform must be ios, macos, or both (got '${TARGET_PLATFORM}')." >&2
    exit 2
    ;;
esac

if [[ "${ARCHIVE_ONLY}" -eq 1 && "${UPLOAD_MODE}" -eq 1 ]]; then
  echo "ERROR: --archive-only and --upload cannot be combined." >&2
  exit 2
fi
bash "${SCRIPT_DIR}/check-carplay-flag.sh"
export ENABLE_CARPLAY="${ENABLE_CARPLAY:-0}"
if [[ "${ENABLE_CARPLAY}" == "1" && "${UNSIGNED_ARCHIVE}" -eq 1 ]]; then
  # Export signs with the entitlements found in the archive, and an unsigned one has none.
  echo "ERROR: ENABLE_CARPLAY=1 needs a signed archive; --unsigned-archive would drop the CarPlay entitlement." >&2
  exit 2
fi
if [[ "${UPLOAD_MODE}" -eq 1 && "${TARGET_PLATFORM}" != "ios" ]] &&
  ! grep -rqs 'com\.apple\.security\.app-sandbox' "${IOS_DIR}/project.yml" "${IOS_DIR}/AppHost"; then
  echo "ERROR: TalusMac has no com.apple.security.app-sandbox entitlement; the Mac App Store rejects uploads without it." >&2
  exit 1
fi

AUTH_ARGS=(-allowProvisioningUpdates)
if [[ -n "${ASC_KEY_PATH:-}" || -n "${ASC_KEY_ID:-}" || -n "${ASC_ISSUER_ID:-}" ]]; then
  if [[ -z "${ASC_KEY_PATH:-}" || -z "${ASC_KEY_ID:-}" || -z "${ASC_ISSUER_ID:-}" ]]; then
    echo "ERROR: ASC_KEY_PATH, ASC_KEY_ID, and ASC_ISSUER_ID must all be provided together." >&2
    exit 1
  fi
  if [[ ! -f "${ASC_KEY_PATH}" ]]; then
    echo "ERROR: ASC_KEY_PATH does not point to an existing .p8 file." >&2
    exit 1
  fi
  AUTH_ARGS+=(
    -authenticationKeyPath "${ASC_KEY_PATH}"
    -authenticationKeyID "${ASC_KEY_ID}"
    -authenticationKeyIssuerID "${ASC_ISSUER_ID}"
  )
fi

VERSION_ARGS=()
if [[ -n "${MARKETING_VERSION:-}" ]]; then
  if [[ ! "${MARKETING_VERSION}" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
    echo "ERROR: MARKETING_VERSION must be one to three period-separated integers (got '${MARKETING_VERSION}')." >&2
    exit 1
  fi
  VERSION_ARGS+=("MARKETING_VERSION=${MARKETING_VERSION}")
fi
if [[ "${UPLOAD_MODE}" -eq 1 && "${MARKETING_VERSION:-$(project_setting MARKETING_VERSION)}" == "0.0.0" ]]; then
  echo "ERROR: The version is 0.0.0, which only main holds. Check out a version tag (git checkout vX.Y.Z) to upload." >&2
  exit 1
fi
if [[ -n "${CURRENT_PROJECT_VERSION:-}" ]]; then
  if [[ ! "${CURRENT_PROJECT_VERSION}" =~ ^[0-9]+(\.[0-9]+){0,2}$ || "${#CURRENT_PROJECT_VERSION}" -gt 18 ]]; then
    echo "ERROR: CURRENT_PROJECT_VERSION must be one to three period-separated integers of at most 18 characters (got '${CURRENT_PROJECT_VERSION}')." >&2
    exit 1
  fi
  VERSION_ARGS+=("CURRENT_PROJECT_VERSION=${CURRENT_PROJECT_VERSION}")
fi

CACHE_BASE="${XDG_CACHE_HOME:-$HOME/.cache}/talus-ios-archive"
export TMPDIR="${CACHE_BASE}/tmp"
OUT_ROOT="${OUTPUT_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/talus-ios-release}"
ARCHIVE_PATH="${OUT_ROOT}/TalusIOS.xcarchive"
EXPORT_DIR="${OUT_ROOT}/export"
EXPORT_PLIST="${OUT_ROOT}/ExportOptions.plist"
DERIVED_DATA="${CACHE_BASE}/DerivedData"

if [[ "${DRY_RUN}" -eq 1 ]]; then
  echo "Dry-run validated:"
  echo "  BUNDLE_ID=com.biermancollective.talus.app"
  echo "  PLATFORM=${TARGET_PLATFORM}"
  echo "  IOS_DIR=${IOS_DIR}"
  echo "  ARCHIVE_PATH=${ARCHIVE_PATH}"
  echo "  EXPORT_DIR=${EXPORT_DIR}"
  echo "  MODE=$([[ "${ARCHIVE_ONLY}" -eq 1 ]] && echo archive-only || ([[ "${UPLOAD_MODE}" -eq 1 ]] && echo upload || echo export))"
  echo "  UNSIGNED_ARCHIVE=${UNSIGNED_ARCHIVE}"
  echo "  MARKETING_VERSION=${MARKETING_VERSION:-$(project_setting MARKETING_VERSION)}"
  echo "  CURRENT_PROJECT_VERSION=${CURRENT_PROJECT_VERSION:-$(project_setting CURRENT_PROJECT_VERSION)}"
  echo "  ENABLE_CARPLAY=${ENABLE_CARPLAY}"
  echo "  TALUS_IOS_MAPLIBRE=${TALUS_IOS_MAPLIBRE:-1}"
  exit 0
fi

XCODEBUILD_CMD="${XCODEBUILD_BIN:-xcodebuild}"
for tool in "${XCODEBUILD_CMD}" xcodegen plutil; do
  if ! command -v "${tool}" >/dev/null 2>&1; then
    echo "ERROR: Required macOS tool '${tool}' is not installed." >&2
    exit 1
  fi
done

mkdir -p "${TMPDIR}" "${OUT_ROOT}" "${EXPORT_DIR}" "${DERIVED_DATA}"
rm -rf "${ARCHIVE_PATH}" "${EXPORT_DIR:?}/"*

DEST_MODE="export"
if [[ "${UPLOAD_MODE}" -eq 1 ]]; then
  DEST_MODE="upload"
fi

sed \
  -e "s/__DEVELOPMENT_TEAM__/${TEAM_ID}/g" \
  -e "s/<string>export<\/string>/<string>${DEST_MODE}<\/string>/g" \
  "${IOS_DIR}/ExportOptions.plist.example" > "${EXPORT_PLIST}"
plutil -lint "${EXPORT_PLIST}" >/dev/null

cd "${IOS_DIR}"
export TALUS_IOS_MAPLIBRE="${TALUS_IOS_MAPLIBRE:-1}"

echo "==> Generating TalusIOS.xcodeproj via XcodeGen (TALUS_IOS_MAPLIBRE=${TALUS_IOS_MAPLIBRE}, ENABLE_CARPLAY=${ENABLE_CARPLAY})..."
xcodegen generate

run_platform_archive() {
  local scheme="$1"
  local destination="$2"
  local archive_out="$3"
  local export_out="$4"
  local signing_args=("CODE_SIGN_STYLE=Automatic")
  if [[ "${UNSIGNED_ARCHIVE}" -eq 1 ]]; then
    signing_args+=("CODE_SIGNING_ALLOWED=NO")
  else
    signing_args+=("${AUTH_ARGS[@]}")
  fi

  # The ${array[@]+...} form keeps macOS bash 3.2 from treating an empty array as unset.
  echo "==> Archiving ${scheme} for ${destination}..."
  nice -n 10 "${XCODEBUILD_CMD}" archive \
    -project TalusIOS.xcodeproj \
    -scheme "${scheme}" \
    -configuration Release \
    -destination "${destination}" \
    -archivePath "${archive_out}" \
    -derivedDataPath "${DERIVED_DATA}" \
    -jobs 3 \
    DEVELOPMENT_TEAM="${TEAM_ID}" \
    ${VERSION_ARGS[@]+"${VERSION_ARGS[@]}"} \
    "${signing_args[@]}"

  if [[ "${UNSIGNED_ARCHIVE}" -eq 1 && "${scheme}" == "TalusMac" ]]; then
    # Export takes entitlements from the signature in the archive; without one it would drop App Sandbox.
    local app="${archive_out}/Products/Applications/Talus.app"
    local framework
    for framework in "${app}"/Contents/Frameworks/*.framework; do
      [[ -e "${framework}" ]] && codesign --force --sign - "${framework}"
    done
    codesign --force --sign - --options runtime --entitlements "${IOS_DIR}/AppHost/TalusMac.entitlements" "${app}"
    codesign --verify --deep --strict "${app}"
  fi

  if [[ -n "${EXPECTED_VERSION:-}" ]]; then
    local archived
    archived="$(plutil -extract ApplicationProperties.CFBundleShortVersionString raw -o - "${archive_out}/Info.plist")"
    if [[ "${archived}" != "${EXPECTED_VERSION}" ]]; then
      echo "ERROR: The archive says ${archived}, but the expected version is ${EXPECTED_VERSION}." >&2
      exit 1
    fi
    echo "==> Archived ${scheme} ${archived} (${CURRENT_PROJECT_VERSION:-$(project_setting CURRENT_PROJECT_VERSION)})"
  fi

  # App Review has no rig, so an upload without the sample region cannot be tried (scripts/sample-region.sh).
  local sample="TalusIOS.app/SampleRegion"
  [[ "${scheme}" == "TalusMac" ]] && sample="Talus.app/Contents/Resources/SampleRegion"
  if [[ "${UPLOAD_MODE}" -eq 1 && ! -s "${archive_out}/Products/Applications/${sample}/manifest.json" ]]; then
    echo "ERROR: The archive carries no sample region. Run scripts/sample-region.sh first." >&2
    exit 1
  fi

  if [[ "${ARCHIVE_ONLY}" -eq 1 ]]; then
    echo "==> Done (archive-only). Release archive: ${archive_out}"
    return 0
  fi

  mkdir -p "${export_out}"
  echo "==> Exporting App Store Connect / TestFlight payload (${scheme}, ${DEST_MODE})..."
  nice -n 10 "${XCODEBUILD_CMD}" -exportArchive \
    -archivePath "${archive_out}" \
    -exportOptionsPlist "${EXPORT_PLIST}" \
    -exportPath "${export_out}" \
    "${AUTH_ARGS[@]}"

  echo "==> Done. Archive: ${archive_out}"
  if [[ "${UPLOAD_MODE}" -eq 0 ]]; then
    echo "==> Exported payload directory: ${export_out}"
  fi
}

if [[ "${TARGET_PLATFORM}" == "ios" || "${TARGET_PLATFORM}" == "both" ]]; then
  run_platform_archive "TalusIOS" "generic/platform=iOS" "${ARCHIVE_PATH}" "${EXPORT_DIR}"
fi

if [[ "${TARGET_PLATFORM}" == "macos" || "${TARGET_PLATFORM}" == "both" ]]; then
  MAC_ARCHIVE="${OUT_ROOT}/TalusMac.xcarchive"
  MAC_EXPORT="${OUT_ROOT}/export-macos"
  rm -rf "${MAC_ARCHIVE}" "${MAC_EXPORT}"
  run_platform_archive "TalusMac" "generic/platform=macOS" "${MAC_ARCHIVE}" "${MAC_EXPORT}"
fi
