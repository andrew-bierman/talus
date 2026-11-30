# Complete the Leadville field workflow

Use the product brief and backlog as acceptance criteria. Work on the existing PR branch while the pilot's hosted check is unavailable. Verify locally, publish independently useful changes, and merge reviewed PRs when checks allow.

## Work and acceptance evidence

1. Prepare bounded authoritative terrain and imagery with reproducible acquisition steps, checked coverage, source terms and measured storage. Keep large inputs out of Git. Load real artifacts alongside the existing BLM and MVUM overlays.
2. Extend the offline field explorer with saved GPX, location and coverage feedback. Test valid tracks, malformed inputs, permission failure and replay with no WAN.
3. Expose regional pack search and capability availability through the existing API and UI. Keep unconfigured engines and failures independent. Route through the configured local Valhalla engine and test coverage and engine unavailability.
4. Develop native pack playback using the stable SwiftUI and Jetpack Compose baselines. Prove a downloaded and verified pack can be re-opened with the rig disconnected. Keep native projects and tool availability honest when hardware gates cannot be executed.
5. Complete staged collection selection, activation and rollback. Verify interruption and recovery against a previously active collection before treating it as field ready.
6. Exercise readiness and lifecycle with real services, document physical hardware measurements and operational limits, and keep handoff and tracker state current. Authenticate operator mutations and keep host controls out of the network-facing process.
7. Run local race, vet, Bun/Portless, Compose, real pack and isolated browser tests as applicable. Review and publish each coherent change, and verify hosted check outcomes before merging.
