# Security Policy

Talus is designed to run on hardware you own — inside a vehicle, cabin, homelab, or laptop — serving immutable geographic archives over loopback, a trusted LAN, or a private VPN.

---

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (`main`) | Yes |

---

## Security Model & Hard Boundaries

### 1. Network Exposure & Read-Only Public Surface

- By default, `./talus serve` and `compose.yaml` bind strictly to loopback (`127.0.0.1:8090`).
- Public viewer endpoints (`/`, `/api/library`, `/api/capabilities`, `/api/search`, `/api/route`, `/archives/{id}`, `/trip-pack/*`) have **no end-user accounts**. Anyone who can reach the configured listener can browse installed maps and download published trip packs.
- **Deployment guidance**: Bind `TALUS_BIND` / `-listen` only to a trusted local interface, travel router LAN, or encrypted overlay (e.g., Tailscale / WireGuard). Do **not** expose Talus directly to the public internet without an authenticated TLS reverse proxy in front of it.

- `/api/assistant/ask` is off unless `TALUS_OLLAMA_URL` is set. That URL must be a loopback address, and the connection ignores proxies, refuses redirects, and refuses non-loopback addresses after name resolution. It has no end-user accounts, runs one question at a time, and can quote saved notes and tracks. See [`docs/assistant.md`](docs/assistant.md).

### 2. Authenticated Operator Boundary (`TALUS_OPERATOR_TOKEN`)

- Collection promotion, rollback, job inspection, and companion service health probes (`/api/operator/*`) are **disabled by default** (`503 Service Unavailable`) whenever `TALUS_OPERATOR_TOKEN` is unset or blank.
- When `TALUS_OPERATOR_TOKEN` is configured, every `/api/operator/*` request is verified using SHA-256 pre-hashing and `crypto/subtle.ConstantTimeCompare` (`401` when missing, `403` on mismatch). Use a high-entropy random secret (at least 32 bytes of randomness) and transmit it only over loopback, a trusted LAN, or TLS.

### 3. Zero Host Container Socket Access

- The browser-facing `talus` server **never** mounts or communicates with the host Docker daemon socket and never executes host container lifecycle commands.
- Companion services (Martin, Valhalla, Kiwix, Atlas) are integrated exclusively over narrow, standard HTTP status and routing endpoints.
- Container definitions (`compose.yaml`, `compose.pilot.yaml`) run non-root (`65532:65532`), with `read_only: true`, `cap_drop: [ALL]`, and `no-new-privileges:true`. This invariant is enforced in automated tests (`TestOpenAPIAndZeroDockerSocketExposure`).

### 4. Artifact Integrity & Path Isolation

- Imported archives, trip packs, and staged collections are verified by full-file SHA-256 digest, bounded manifest size limits (`<= 64 KiB`), PMTiles v3 header/section checks, SQLite `PRAGMA quick_check` (`query_only = ON`), and strict relative-path validation before atomic publication.
- Failed or tampered transfers stay isolated in `.import-*`, `.partial`, or `staging/` directories and never overwrite the active verified library.

---

## Reporting a Vulnerability

Please **do not** report undisclosed security vulnerabilities in public GitHub issues.

1. Use **[GitHub Private Vulnerability Reporting](https://github.com/andrew-bierman/talus/security/advisories/new)** on this repository to submit a confidential report with reproduction steps, affected component (`talus` server, `ui/`, `compose*.yaml`, `apps/android`, or `apps/ios`), and impact assessment.
2. Maintainers will acknowledge receipt within **72 hours**, confirm reproduction, and coordinate a fix and regression test before public disclosure.
