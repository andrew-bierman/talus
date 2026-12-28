"""Unit tests for scripts/wait-native-clients.py."""
from __future__ import annotations

import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/wait-native-clients.py"

spec = importlib.util.spec_from_file_location("wait_native_clients", SCRIPT)
assert spec and spec.loader
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


def j(obj) -> tuple[int, str, str]:
    return 0, json.dumps(obj), ""


class WaitNativeClientsTests(unittest.TestCase):
    def test_direct_success_passes(self) -> None:
        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"]:
                return j([{"databaseId": 100, "status": "completed", "conclusion": "success", "headSha": "merged111"}])
            if args[:3] == ["run", "view", "100"]:
                return j({"databaseId": 100, "status": "completed", "conclusion": "success", "headSha": "merged111"})
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(repo="o/r", tag_sha="tagsha", run_fn=fake_gh, sleep_fn=lambda _: None)
        self.assertTrue(ok, msg)
        self.assertIn("100", msg)

    def test_direct_failure_blocks_without_looking_for_superseding_runs(self) -> None:
        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"]:
                return j([{"databaseId": 100, "status": "completed", "conclusion": "failure", "headSha": "merged111"}])
            if args[:3] == ["run", "view", "100"]:
                return j({"databaseId": 100, "status": "completed", "conclusion": "failure", "headSha": "merged111"})
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(repo="o/r", tag_sha="tagsha", run_fn=fake_gh, sleep_fn=lambda _: None)
        self.assertFalse(ok)
        self.assertIn("failure", msg)

    def test_cancelled_run_accepts_superseding_in_progress_main_run_with_no_ios_diff(self) -> None:
        watched = []

        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"] and "--commit" in args:
                return j([{"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"}])
            if args[:3] == ["run", "view", "100"]:
                return j({"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"})
            if args[:2] == ["run", "list"]:
                return j(
                    [
                        {"databaseId": 102, "status": "in_progress", "conclusion": "", "headSha": "newer222"},
                        {"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"},
                    ]
                )
            if args[:2] == ["api", "repos/o/r/compare/merged111...newer222"]:
                return j({"status": "ahead", "files": [{"filename": "internal/places/search.go"}]})
            if args[:3] == ["run", "view", "102"]:
                if not watched:
                    return j({"databaseId": 102, "status": "in_progress", "conclusion": "", "headSha": "newer222"})
                return j({"databaseId": 102, "status": "completed", "conclusion": "success", "headSha": "newer222"})
            if args[:3] == ["run", "watch", "102"]:
                watched.append(102)
                return 0, "", ""
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(repo="o/r", tag_sha="tagsha", run_fn=fake_gh, sleep_fn=lambda _: None)
        self.assertTrue(ok, msg)
        self.assertEqual(watched, [102])
        self.assertIn("superseding run 102", msg)

    def test_cancelled_run_rejects_superseding_run_when_ios_changed(self) -> None:
        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"] and "--commit" in args:
                return j([{"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"}])
            if args[:3] == ["run", "view", "100"]:
                return j({"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"})
            if args[:2] == ["run", "list"]:
                return j([{"databaseId": 102, "status": "completed", "conclusion": "success", "headSha": "newer222"}])
            if args[:2] == ["api", "repos/o/r/compare/merged111...newer222"]:
                return j({"status": "ahead", "files": [{"filename": "apps/ios/AppHost/App.swift"}]})
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(repo="o/r", tag_sha="tagsha", run_fn=fake_gh, sleep_fn=lambda _: None)
        self.assertFalse(ok)
        self.assertIn("modified apps/ios/", msg)

    def test_cancelled_run_fails_closed_on_truncated_compare(self) -> None:
        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"] and "--commit" in args:
                return j([{"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"}])
            if args[:3] == ["run", "view", "100"]:
                return j({"databaseId": 100, "status": "completed", "conclusion": "cancelled", "headSha": "merged111"})
            if args[:2] == ["run", "list"]:
                return j([{"databaseId": 102, "status": "completed", "conclusion": "success", "headSha": "newer222"}])
            if args[:2] == ["api", "repos/o/r/compare/merged111...newer222"]:
                return j({"status": "ahead", "files": [{"filename": f"docs/{i}.md"} for i in range(300)]})
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(repo="o/r", tag_sha="tagsha", run_fn=fake_gh, sleep_fn=lambda _: None)
        self.assertFalse(ok)
        self.assertIn("reached 300 files", msg)

    def test_missing_run_fails_after_poll_exhaustion(self) -> None:
        sleeps = []

        def fake_gh(args):
            if args[:2] == ["api", "repos/o/r/commits/tagsha"]:
                return j({"parents": [{"sha": "merged111"}]})
            if args[:2] == ["run", "list"]:
                return j([])
            raise AssertionError(f"unexpected gh call: {args}")

        ok, msg = gate.wait_for_native_clients(
            repo="o/r",
            tag_sha="tagsha",
            poll_attempts=3,
            poll_interval=0.1,
            run_fn=fake_gh,
            sleep_fn=sleeps.append,
        )
        self.assertFalse(ok)
        self.assertEqual(len(sleeps), 2)
        self.assertIn("No Native Clients run found", msg)


if __name__ == "__main__":
    unittest.main()
