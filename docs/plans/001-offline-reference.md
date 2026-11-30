# Offline regional library reference

Deliver a standalone, owner-operated regional geographic library. Build the smallest product that demonstrates a user-owned archive can be imported, inspected and browsed after WAN loss. Keep routing, search and knowledge behind independent service boundaries. PackRat may consume those endpoints in the future.

## Implementation units

1. Implement a local operator CLI and read-only server in Go. Publish content-addressed PMTiles via staged copy and an atomic manifest. Require source and attribution metadata; calculate SHA-256 while importing and provide a separate verification command. Use Go's standard HTTP range handling. Test interrupted or invalid imports, concurrent publication, byte ranges and corrupt entries.
2. Bundle MapLibre and the official PMTiles client locally. Show coverage, provenance, and multiple archives in a map and library view. Support the Protomaps sample schema and schema-driven vector preview. Provide configured links to existing services. Verify against an actual upstream extract; use a synthetic fixture to test controlled failures.
3. Package the read-only server behind loopback by default with Compose and provide a no-container runner. Document active versus absent capabilities, WAN-free provisioning, trusted LAN access, and optional Kiwix, Martin, routing and search integrations. Verify HTTP via the packaged static assets; validate the Compose model and attempt isolated browser testing.
4. Deliver upstream comparison, datasets, field-deployment findings and staged backlog. Final recommendation is contingent on source evidence and the actual running slice.

## Decision record

- Standalone, user-directed. A PackRat feature would bind the infrastructure to one client.
- Existing engines and standard formats, user-directed. Custom routing, geocoding, tile processing and replication would duplicate mature projects.
- Trial Go for this slice because streaming I/O, standard-library HTTP ranges and portable binaries cover its runtime with few dependencies. Reevaluate before introducing job orchestration. Use Compose as an optional delivery mechanism, not a data dependency.
- Workstation prepares archives; a field node serves completed immutable versions. Preserve local sidecars so the library can be recovered without an application database.
- Florence is a small upstream verification fixture. Use a Colorado area for the next outdoor data proof. Public or multi-user deployment requires a separately authenticated operator boundary.
