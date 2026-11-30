# Talus contributor conventions

Use a gitmoji at the start of every new commit subject. Keep each commit small and give it an imperative summary.

Run verification locally while GitHub-hosted CI is unavailable. Keep docs/handoff.md current with the latest commits, test results, generated data locations, and remaining work. Keep acquired datasets and build artifacts out of Git.

Add focused regression tests as behavior changes. Prefer normal CLI, HTTP, and UI entry points with real temporary storage and representative data. Cover the main success case and the failure, recovery, compatibility, or concurrency conditions that put it at risk. Use mocks at external boundaries when needed. Verify critical tests fail when the behavior they protect is deliberately broken in a scratch copy.

Finish migrations in one canonical path. Update callers, scripts, configuration, tests, and docs together. Remove superseded paths from the active implementation and document any operator action needed to preserve existing data.

Use Bun for workspace installs, scripts, and JavaScript tests. Keep bun.lock as the only package-manager lockfile.
