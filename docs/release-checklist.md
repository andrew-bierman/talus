# Release & Public Launch Checklist (`v0.1.0`)

This runbook covers the pre-publish verification gates, `v0.1.0` tag cut, and manual GitHub visibility switch for **Talus** (`andrew-bierman/talus`).

> **Operator-Only Boundary:** Agents and CI scripts must **never** run `gh repo edit --visibility public` automatically. The maintainer changes visibility manually after reviewing the checks below. Merging a version bump to `main` tags and publishes that version automatically, so review the checks before merging the bump.

---

## 1. Environment Hygiene

Run all heavy verification suites on SSD scratch space (never `/tmp` tmpfs) and under `nice -n 10`:

```sh
export TMPDIR="$HOME/.cache/talus-release/tmp"
mkdir -p "$TMPDIR"
git checkout main
git pull --ff-only origin main
git status --short   # must be empty
```

Confirm no untracked pilot datasets or scratch directories are staged:

- `.local-tmp/` and `reference-data/` are gitignored and untracked.
- `bun.lock` is the sole lockfile in the repository (no `package-lock.json`, `yarn.lock`, or `pnpm-lock.yaml`).
- Every tracked file is `<= 524,288` bytes (`512 KiB`) except explicitly allowlisted screenshot PNGs under `docs/assets/`.

---

## 2. Automated Verification Gates

All four verification suites must exit `0` on the exact commit being tagged:

### 2.1 Canonical 8-Gate Local CI (`bun run check`)

```sh
TMPDIR="$HOME/.cache/talus-release/tmp" nice -n 10 bun run check
```

Verifies:
1. `repo-hygiene` — zero host path leaks, sole `bun.lock`, zero hand-written `.js`/`.mjs`/`.cjs` sources outside compiled `ui/` outputs, zero `docker.sock` mounts in `compose*.yaml`, tracked file size ceiling (`<= 512 KiB`).
2. `beads-hygiene` — valid `.beads/issues.jsonl` schema and issue graph.
3. `bun-workspace` — `@talus/web` `tsc --noEmit`, unit tests, code-split `ui/app.js` + `ui/chunks/*.js` + `ui/manifest.webmanifest` + compiled `ui/sw.js` (`apps/web/src/sw.ts`) build, `Noto Sans` offline SDF glyphs, Portless `:1355` dev proxy, `scripts/prepare-region.sh --self-test`, and the script tests (`check-local`, `demo`, `prepare-region`, `visual-qa-web`).
4. `go-suite` — `go vet ./...` and `go test -race ./...` across core archive, slicer, global acquirer, storage deletion, user store, signing, and mDNS packages.
5. `docker-compose` — `docker compose` v5.8.1 config validation across core, pilot, pack, and routing profiles (`read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`).
6. `ios-contracts` — `apps/ios/Sources/TalusPackCore/openapi.json` byte-for-byte parity with `./talus openapi`, Swift 6.4 source checks, and pack fixture parity.
7. `android-unit` — `:app:testDebugUnitTest` and `:app:testReleaseUnitTest` (`PackStoreTest`, and the release proof-log gate).
8. `browser-headless` — WAN-blocked headless Chromium UI suite (`tests/integration/explorer.test.ts`, `0` external requests).

### 2.2 Full-Stack WAN-Blocked End-to-End Suite (`bun run test:e2e`)

Run in **both** real-pilot mode and fresh-clone synthetic mode (matching what an external contributor gets right after `git clone`):

```sh
# 1. Pilot / local workstation mode
TMPDIR="$HOME/.cache/talus-release/tmp" env -u DISPLAY -u WAYLAND_DISPLAY nice -n 10 bun run test:e2e

# 2. Fresh-clone synthetic mode (zero pre-built datasets required)
TALUS_E2E_SYNTHETIC=1 TMPDIR="$HOME/.cache/talus-release/tmp" env -u DISPLAY -u WAYLAND_DISPLAY nice -n 10 bun run test:e2e
```

Covers the end-to-end tests across `journeys.e2e.test.ts`, `server-lifecycle.e2e.test.ts` (no browser: embedded bundle, `SIGKILL` recovery, damaged pack refusal), `global.e2e.test.ts` (`NW`, `NE`, `SW`, `SE` hemispheres with zero Leadville data mounted), and `storage-pwa.e2e.test.ts` (`/manifest.webmanifest`, `/sw.js`, and token-gated `DELETE /api/operator/packs/{id}` + `DELETE /api/operator/library/{sha256}`).

### 2.3 Two-Node Disconnected Field Simulation & Fault Drills

```sh
TMPDIR="$HOME/.cache/talus-release/tmp" nice -n 10 bun run test:field-sim
TMPDIR="$HOME/.cache/talus-release/tmp" nice -n 10 bun run drill:faults
```

Verifies Home Rig -> Field Rig `rsync` & resumable HTTP `206 Range` transfer, disconnected WAN-blocked operation, corrupted + `SIGKILL`-interrupted `v2` staging rollback safety, and `MemoryMax=256M` cgroup v2 RSS bounds.

---

## 3. Licensing, Security & Documentation Audit

Verify governance and attribution files before flipping visibility:

- [ ] [`LICENSE`](../LICENSE) — Apache License 2.0 present at repository root.
- [ ] [`NOTICE`](../NOTICE) & [`licenses/`](../licenses/) — attributions current for `MapLibre GL JS` (BSD-3-Clause), `PMTiles` (BSD-3-Clause), `Noto Sans` SDF glyphs (SIL OFL-1.1), and bundled `@talus/web` MIT dependencies (`React`, `@tanstack/react-query`, `jotai`, `Lucide`, `Motion`, `Vaul`, `@radix-ui/*`, `clsx`, `tailwind-merge`).
- [ ] [`SECURITY.md`](../SECURITY.md) — private vulnerability reporting flow, trusted-LAN deployment posture, constant-time `TALUS_OPERATOR_TOKEN` boundary, and zero-`docker.sock` invariant documented.
- [ ] [`CHANGELOG.md`](../CHANGELOG.md) & [`ROADMAP.md`](../ROADMAP.md) — `## [0.1.0]` release notes and verified hardware/field gates accurate.

---

## 4. Tag `v0.1.0` & Publish GitHub Release

Once sections 1–3 are green on `main`:

```sh
# Build a clean static release binary + SHA-256 checksum (optional release asset)
mkdir -p dist
bun install --frozen-lockfile --ignore-scripts
bun run build
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/talus-linux-amd64 .
(cd dist && sha256sum talus-linux-amd64 > SHA256SUMS)

# Create and push annotated v0.1.0 tag
git tag -a v0.1.0 -m "Talus v0.1.0 — Offline global overlanding maps & portable trip-pack appliance"
git push origin v0.1.0

# Create GitHub Release with dist binaries and CHANGELOG notes
gh release create v0.1.0 \
  dist/talus-linux-amd64 \
  dist/SHA256SUMS \
  --repo andrew-bierman/talus \
  --title "Talus v0.1.0" \
  --verify-tag \
  --generate-notes
```

*(Clean up the untracked `dist/` folder afterward with `rm -rf dist`.)*

### Later releases

1. In a pull request, run `bun run bump X.Y.Z` and move the `[Unreleased]` entries in `CHANGELOG.md` into a new `## [X.Y.Z] - YYYY-MM-DD` section.
2. Merge it. [`auto-release.yml`](../.github/workflows/auto-release.yml) waits for the Checks and Native Clients workflows to pass on the merged commit, creates the annotated tag `vX.Y.Z`, and starts [`release.yml`](../.github/workflows/release.yml) on it.
3. `release.yml` builds `talus-linux-amd64`, `talus-linux-arm64`, and `SHA256SUMS`, and publishes them with the `CHANGELOG.md` section as release notes. Pushing a `vX.Y.Z` tag by hand runs the same workflow.

If CI fails, fix or rerun it, then rerun the failed Auto Release job. To release the top `CHANGELOG.md` version by hand when it has no tag, run `gh workflow run auto-release.yml`.

---

## 5. Flip Repository Visibility to Public (Maintainer Manual Step)

1. Confirm current repository visibility and default branch:

   ```sh
   gh repo view andrew-bierman/talus --json nameWithOwner,visibility,defaultBranchRef
   ```

2. Enable GitHub Private Vulnerability Reporting and branch protection on `main` (require PRs + status checks, block force-pushes).

3. Flip `andrew-bierman/talus` to public when ready:

   ```sh
   gh repo edit andrew-bierman/talus \
     --visibility public \
     --accept-visibility-change-consequences
   ```

4. **Post-publish smoke check**:
   - Confirm [`.github/workflows/checks.yaml`](../.github/workflows/checks.yaml) triggers and passes on `main`.
   - Clone `https://github.com/andrew-bierman/talus.git` into an unauthenticated scratch directory and run `bun install --frozen-lockfile --ignore-scripts && TALUS_E2E_SYNTHETIC=1 bun run test:e2e`.
