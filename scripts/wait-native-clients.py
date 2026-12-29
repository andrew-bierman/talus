#!/usr/bin/env python3
"""Wait for Native Clients CI before TestFlight upload, tolerating cancelled superseded main runs.

When rapid PRs merge to main, native.yaml cancels an older main push run so macmini
does not queue redundant Xcode jobs. If the tagged commit's Native Clients run was
cancelled (not failed), this gate accepts a newer passing main push run strictly ahead
of the tagged commit ONLY when no files under apps/ios/ changed between them.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable, Literal

IOS_PREFIX = "apps/ios/"
COMPARE_FILE_CAP = 300
CompareOutcome = Literal["ios_unchanged", "superseded_ios", "other_reject"]
WaitOutcome = Literal["pass", "skip", "fail"]


def _run_gh(args: list[str], timeout: int = 3600) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["gh", *args],
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )
    return proc.returncode, proc.stdout, proc.stderr


def _gh_json(run_fn: Callable[[list[str]], tuple[int, str, str]], args: list[str]) -> Any:
    rc, out, err = run_fn(args)
    if rc != 0:
        raise RuntimeError(f"gh {' '.join(args)} failed (rc={rc}): {(err or out).strip()}")
    try:
        return json.loads(out)
    except ValueError as exc:
        raise RuntimeError(f"gh {' '.join(args)} returned invalid JSON: {exc}") from exc


def resolve_parent_sha(
    repo: str,
    tag_sha: str,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
) -> str:
    commit = _gh_json(run_fn, ["api", f"repos/{repo}/commits/{tag_sha}"])
    parents = commit.get("parents") or []
    if not parents or not parents[0].get("sha"):
        raise RuntimeError(f"Commit {tag_sha} has no parent commit.")
    return str(parents[0]["sha"])


def find_commit_run(
    repo: str,
    workflow: str,
    commit_sha: str,
    *,
    poll_attempts: int = 30,
    poll_interval: float = 10.0,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> dict[str, Any] | None:
    for attempt in range(poll_attempts):
        runs = _gh_json(
            run_fn,
            [
                "run",
                "list",
                "--repo",
                repo,
                "--workflow",
                workflow,
                "--branch",
                "main",
                "--event",
                "push",
                "--commit",
                commit_sha,
                "--limit",
                "1",
                "--json",
                "databaseId,status,conclusion,headSha,createdAt",
            ],
        )
        if runs:
            return runs[0]
        if attempt + 1 < poll_attempts:
            sleep_fn(poll_interval)
    return None


def watch_until_completed(
    repo: str,
    run_id: int,
    *,
    watch_interval: int = 30,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
) -> dict[str, Any]:
    view_args = [
        "run",
        "view",
        str(run_id),
        "--repo",
        repo,
        "--json",
        "databaseId,status,conclusion,headSha",
    ]
    info = _gh_json(run_fn, view_args)
    if info.get("status") != "completed":
        # Ignore watch exit code; inspect final status/conclusion explicitly below.
        run_fn(["run", "watch", str(run_id), "--repo", repo, "--interval", str(watch_interval)])
        info = _gh_json(run_fn, view_args)
    return info


def classify_compare_ios(
    repo: str,
    base_sha: str,
    head_sha: str,
    *,
    ios_prefix: str = IOS_PREFIX,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
) -> tuple[CompareOutcome, str]:
    """Classify head_sha relative to base_sha for superseding checks."""
    cmp_data = _gh_json(run_fn, ["api", f"repos/{repo}/compare/{base_sha}...{head_sha}"])
    status = cmp_data.get("status")
    if status != "ahead":
        return "other_reject", f"commit {head_sha[:12]} is {status!r} relative to {base_sha[:12]} (expected 'ahead')"
    files = cmp_data.get("files") or []
    if len(files) >= COMPARE_FILE_CAP:
        return (
            "other_reject",
            f"compare {base_sha[:12]}...{head_sha[:12]} reached {len(files)} files (cannot prove {ios_prefix} unchanged)",
        )
    ios_changed = [
        f.get("filename", "")
        for f in files
        if str(f.get("filename", "")).startswith(ios_prefix)
        or str(f.get("previous_filename", "")).startswith(ios_prefix)
    ]
    if ios_changed:
        return "superseded_ios", f"newer main commit {head_sha[:12]} modified {ios_prefix} ({ios_changed[0]})"
    return "ios_unchanged", f"newer main commit {head_sha[:12]} is strictly ahead with no {ios_prefix} changes"


def compare_ios_unchanged(
    repo: str,
    base_sha: str,
    head_sha: str,
    *,
    ios_prefix: str = IOS_PREFIX,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
) -> tuple[bool, str]:
    """Return (safe_to_supersede, reason) for a candidate head_sha ahead of base_sha."""
    outcome, reason = classify_compare_ios(
        repo,
        base_sha,
        head_sha,
        ios_prefix=ios_prefix,
        run_fn=run_fn,
    )
    return outcome == "ios_unchanged", reason


def wait_for_native_clients(
    *,
    repo: str,
    tag_sha: str,
    workflow: str = "native.yaml",
    ios_prefix: str = IOS_PREFIX,
    poll_attempts: int = 30,
    poll_interval: float = 10.0,
    watch_interval: int = 30,
    max_supersede_hops: int = 5,
    skip_on_superseded: bool = True,
    run_fn: Callable[[list[str]], tuple[int, str, str]] = _run_gh,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> tuple[WaitOutcome, str]:
    merged_sha = resolve_parent_sha(repo, tag_sha, run_fn=run_fn)
    initial = find_commit_run(
        repo,
        workflow,
        merged_sha,
        poll_attempts=poll_attempts,
        poll_interval=poll_interval,
        run_fn=run_fn,
        sleep_fn=sleep_fn,
    )
    if not initial:
        return "fail", f"No Native Clients run found for {merged_sha}."

    final = watch_until_completed(
        repo,
        int(initial["databaseId"]),
        watch_interval=watch_interval,
        run_fn=run_fn,
    )
    conclusion = str(final.get("conclusion") or "")
    if conclusion == "success":
        return "pass", f"Native Clients run {final['databaseId']} passed on {merged_sha[:12]}."
    if conclusion != "cancelled":
        return (
            "fail",
            f"Native Clients run {final['databaseId']} on {merged_sha[:12]} ended with {conclusion!r}; "
            "nothing was uploaded. Re-run it, then re-run this workflow.",
        )

    # Run was cancelled (typically superseded by a newer push to main). Check whether a newer
    # main push run strictly ahead of merged_sha with zero apps/ios/ changes passes; if a
    # newer main commit modified apps/ios/, this tag is superseded and can skip upload cleanly.
    seen_run_ids = {int(final["databaseId"])}
    superseded_ios_reason = ""
    for _ in range(max_supersede_hops):
        recent = _gh_json(
            run_fn,
            [
                "run",
                "list",
                "--repo",
                repo,
                "--workflow",
                workflow,
                "--branch",
                "main",
                "--event",
                "push",
                "--limit",
                "15",
                "--json",
                "databaseId,status,conclusion,headSha,createdAt",
            ],
        )
        candidate: dict[str, Any] | None = None
        last_reject_reason = ""
        for run in recent:
            rid = int(run["databaseId"])
            head_sha = str(run.get("headSha") or "")
            if rid in seen_run_ids or head_sha == merged_sha:
                continue
            status = str(run.get("status") or "")
            conc = str(run.get("conclusion") or "")
            if status == "completed" and conc == "cancelled":
                continue
            cmp_outcome, reason = classify_compare_ios(
                repo,
                merged_sha,
                head_sha,
                ios_prefix=ios_prefix,
                run_fn=run_fn,
            )
            if cmp_outcome != "ios_unchanged":
                if cmp_outcome == "superseded_ios" and not superseded_ios_reason:
                    superseded_ios_reason = reason
                last_reject_reason = reason
                continue
            if status == "completed" and conc != "success":
                return (
                    "fail",
                    f"Superseding Native Clients run {rid} on {head_sha[:12]} ended with {conc!r}; nothing was uploaded.",
                )
            candidate = run
            break

        if candidate is None:
            if not superseded_ios_reason:
                main_outcome, main_reason = classify_compare_ios(
                    repo,
                    merged_sha,
                    "main",
                    ios_prefix=ios_prefix,
                    run_fn=run_fn,
                )
                if main_outcome == "superseded_ios":
                    superseded_ios_reason = main_reason
            if superseded_ios_reason and skip_on_superseded:
                return (
                    "skip",
                    f"Native Clients run {final['databaseId']} on {merged_sha[:12]} was cancelled and superseded "
                    f"({superseded_ios_reason}); skipping TestFlight upload for this tag.",
                )
            detail = f" ({last_reject_reason})" if last_reject_reason else ""
            return (
                "fail",
                f"Native Clients run {final['databaseId']} on {merged_sha[:12]} was cancelled and no eligible "
                f"superseding main run was found{detail}. Ship the newer version tag or re-run Native Clients.",
            )

        sup_id = int(candidate["databaseId"])
        seen_run_ids.add(sup_id)
        sup_final = watch_until_completed(repo, sup_id, watch_interval=watch_interval, run_fn=run_fn)
        sup_conc = str(sup_final.get("conclusion") or "")
        sup_sha = str(sup_final.get("headSha") or candidate.get("headSha") or "")
        if sup_conc == "success":
            return (
                "pass",
                f"Native Clients run {final['databaseId']} on {merged_sha[:12]} was cancelled; "
                f"accepted superseding run {sup_id} on {sup_sha[:12]} (no {ios_prefix} diff).",
            )
        if sup_conc != "cancelled":
            return (
                "fail",
                f"Superseding Native Clients run {sup_id} on {sup_sha[:12]} ended with {sup_conc!r}; nothing was uploaded.",
            )

    if skip_on_superseded:
        main_outcome, main_reason = classify_compare_ios(
            repo,
            merged_sha,
            "main",
            ios_prefix=ios_prefix,
            run_fn=run_fn,
        )
        if main_outcome == "superseded_ios":
            return (
                "skip",
                f"Native Clients run {final['databaseId']} on {merged_sha[:12]} was cancelled and superseded "
                f"({main_reason}); skipping TestFlight upload for this tag.",
            )

    return (
        "fail",
        f"Native Clients run on {merged_sha[:12]} remained superseded after {max_supersede_hops} hops; re-run TestFlight once main settles.",
    )


def _write_github_output(path_str: str, skip_upload: bool) -> None:
    if not path_str:
        return
    with Path(path_str).open("a", encoding="utf-8") as fh:
        fh.write(f"skip_upload={'true' if skip_upload else 'false'}\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Wait for Native Clients CI before TestFlight upload.")
    parser.add_argument("--repo", required=True, help="GitHub repository (owner/name)")
    parser.add_argument("--tag-sha", required=True, help="Commit SHA of the version tag")
    parser.add_argument("--workflow", default="native.yaml", help="Native CI workflow file")
    parser.add_argument("--poll-attempts", type=int, default=30)
    parser.add_argument("--poll-interval", type=float, default=10.0)
    parser.add_argument("--watch-interval", type=int, default=30)
    parser.add_argument("--github-output", default="", help="Optional path to $GITHUB_OUTPUT")
    parser.add_argument("--force-upload", default="false", help="When true, fail instead of skipping superseded tags")
    args = parser.parse_args(argv)

    force_upload = str(args.force_upload).strip().lower() in {"1", "true", "yes"}
    outcome, msg = wait_for_native_clients(
        repo=args.repo,
        tag_sha=args.tag_sha,
        workflow=args.workflow,
        poll_attempts=args.poll_attempts,
        poll_interval=args.poll_interval,
        watch_interval=args.watch_interval,
        skip_on_superseded=not force_upload,
        run_fn=_run_gh,
    )
    if outcome == "pass":
        _write_github_output(args.github_output, skip_upload=False)
        print(msg)
        return 0
    if outcome == "skip":
        _write_github_output(args.github_output, skip_upload=True)
        print(f"::notice::{msg}")
        summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "")
        if summary_path:
            with Path(summary_path).open("a", encoding="utf-8") as fh:
                fh.write(f"Skipped TestFlight upload: {msg}\n")
        return 0
    print(f"::error::{msg}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
