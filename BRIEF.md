# BRIEF — Talus (andrew-bierman/talus): fix open bugs + codify live E2E

You are the Gemini 4 Neon coding agent taking over Talus (self-hosted offline field appliance). Andrew must NOT have to manage Talus chats by hand. Compound Engineering (brainstorm, plan, work, review, compound), Gitmoji commits, no AI attribution, merge with `--merge` after green checks + independent review.

Repo: this directory (~/Code/talus), fresh clone of main at 279c52d (v0.2.0).

## CRITICAL safety
- The LIVE Talus demo server runs on 100.110.139.64:8095 (pid owned by the "AGY | Talus Swarm" block in Rex session c1d91b). DO NOT kill, restart, or redeploy it, and do not bind tests to :8095, :8093, :8091 or :8092. Run your own server on a free high port (e.g. 18095) with its own temp state under ~/.cache/agy-talus.
- The old Talus Swarm banner "2 members failed" is stale quota noise from Dec 15 (workers hit Claude third-party 429s; ios-native hit the weekly Claude quota at 3:48 PM MT after its v0.2.0 work was already merged). v0.2.0 shipped fine. Do not resume that swarm.
- Never touch mac-mini, nzxt, or mbp. Never restart Rex. Never use /tmp.

## Open issues (priority order)
1. #33 — `talus --help`, `-h`, `help`, `version`, `--version` all print "unknown command" and exit 1; bare `talus` exits 1; `talus serve --help` exits 1. Fix: help prints command list and exits 0; version prints `talus 0.2.0` (+ commit) and exits 0; `serve --help` exits 0.
2. #34 — E2E coverage spec from Startup QA Bot (flows T1–T6: build + demo.sh + verify, serve read-only endpoints, operator gating, browser journeys in CI with Journey 1 cold-start flake fix, CLI contract, docker compose health). Codify as real non-mocked tests and add a CI job that runs `bun run test:e2e` on every PR.
3. #32 — de-slop README and update GitHub About (README badge still says v0.1.0).
4. Then assess #1, #2, #3, #5 (engines/connections, Colorado pilot terrain/NAIP/search, field hardware deployment/recovery, native offline playback) — read each, determine what is already delivered in v0.2.0, comment findings, and implement the next unblocked slice that can be verified on omarchy.

## Verification (real, live)
- Build the binary, run the CLI contract checks from #33 against the built binary.
- Start YOUR OWN server on a free port and run curl assertions + `bun run test:e2e` against it (Playwright against the real server, no mocks). Also do a read-only smoke of the live :8095 (`curl http://100.110.139.64:8095/health`) without disturbing it.
- Open PRs, independent review, merge with `--merge` when green. Comment on and close fixed issues with evidence.
- Keep HANDOFF.md and REPORT.md (<=15 lines) in this directory current.
