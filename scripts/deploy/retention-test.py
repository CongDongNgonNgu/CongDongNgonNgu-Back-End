import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import retention


class RetentionTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        (self.base / "dist" / "assets").mkdir(parents=True)
        (self.base / ".releases").mkdir()
        (self.base / ".env").write_text("fixture")
        self.ledger = self.base / ".deployment-ledger.jsonl"

    def group(self, i, status="verified"):
        sha = f"{i:040x}"
        run = sha + "-1-1"
        release = self.base / ".releases" / run
        original = self.base / (".cdnn-next-" + run)
        rollback = self.base / (".cdnn-rollback-" + run)
        for p in (release, original, rollback):
            p.mkdir()
        (release / ".source-sha").write_text(sha)
        (release / "activation-intent.json").write_text(json.dumps({
            "sha": sha, "candidate": str(original), "new_inode": "1:2",
        }))
        if status:
            with self.ledger.open("a") as ledger:
                ledger.write(json.dumps({
                    "attempted_sha": sha, "result": status,
                    "retained_original": str(original),
                    "backup_inode": retention.inode(original),
                    "live_inode": "1:2", "timestamp": str(i),
                }) + "\n")
        return release, original, rollback

    def actions(self, app="backend", refs=()):
        return {p for _, p in retention.plan(self.base, app, refs)}

    def test_limit_and_live_dependencies(self):
        groups = [self.group(i) for i in range(1, 5)]
        (groups[0][0] / "node_modules").mkdir()
        (self.base / "dist" / "node_modules").symlink_to(groups[0][0] / "node_modules")
        (groups[1][0] / "node_modules").mkdir()
        (groups[2][1] / "node_modules").symlink_to(groups[1][0] / "node_modules")
        actions = self.actions()
        self.assertIn(groups[0][1], actions)
        self.assertIn(groups[1][1], actions)
        self.assertNotIn(groups[0][0], actions)
        self.assertNotIn(groups[1][0], actions)
        self.assertNotIn(groups[2][1], actions)
        self.assertNotIn(groups[3][1], actions)
        with patch.object(retention, "process_references", return_value=set()):
            retention.cleanup(self.base, "backend", False)
            self.assertTrue(groups[0][1].exists())
            retention.cleanup(self.base, "backend", True)
        self.assertFalse(groups[0][1].exists())
        self.assertFalse(groups[1][1].exists())
        self.assertTrue((self.base / "dist" / "node_modules").is_dir())
        self.assertEqual((self.base / ".env").read_text(), "fixture")
        self.assertTrue(self.ledger.exists())
        self.assertTrue((self.base / ".deployment-history" / groups[3][0].name / "activation-intent.json").exists())
        self.assertEqual(self.actions(), set())

    def test_interruption_and_failed_rollback(self):
        self.group(1)
        self.group(2, None)
        with self.assertRaisesRegex(ValueError, "Unresolved deployment"):
            self.actions()
        with self.ledger.open("a") as ledger:
            ledger.write(json.dumps({
                "attempted_sha": f"{2:040x}", "result": "rollback_failed",
                "retained_original": str(self.base / (".cdnn-next-" + f"{2:040x}-1-1")),
            }) + "\n")
        with self.assertRaises(ValueError):
            self.actions()

    def test_assets_process_and_bootstrap(self):
        old, original, rollback = self.group(1, "rolled_back")
        (rollback / "assets").mkdir()
        (rollback / "assets" / "old.js").write_text("old")
        self.assertNotIn(rollback, self.actions("frontend"))
        (self.base / "dist" / "assets" / "old.js").write_text("old")
        self.assertIn(rollback, self.actions("frontend"))
        self.assertNotIn(original, self.actions("frontend", [str(original / "index.html")]))
        (self.base / ".bootstrap-state.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "Bootstrap"):
            self.actions()

    def test_lock_and_interrupted_upload(self):
        release = self.base / ".releases" / ("a" * 40 + "-1-1")
        release.mkdir()
        (release / ".retention-staging").touch()
        self.assertIn(release, self.actions())
        lock = self.base / ".deploy.lock"
        with lock.open("w") as fd:
            fcntl.flock(fd, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                retention.cleanup(self.base, "backend", True)
            self.assertTrue(release.exists())
        with patch.object(retention, "process_references", return_value=set()):
            retention.cleanup(self.base, "backend", True)
        self.assertFalse(release.exists())

    def test_real_process_reference(self):
        _, original, _ = self.group(1, "rolled_back")
        proc = subprocess.Popen(["sleep", "30"], cwd=original)
        try:
            processes = [Path("/proc") / str(proc.pid)]
            refs = retention.process_references(self.base, processes)
            self.assertIn(str(original), refs)
            self.assertNotIn(original, self.actions(refs=refs))
            with patch.object(retention.os, "readlink", side_effect=PermissionError):
                with self.assertRaisesRegex(ValueError, "Cannot inspect application process"):
                    retention.process_references(self.base, processes)
        finally:
            proc.terminate()
            proc.wait(timeout=5)

    def test_mixed_ownership_in_reference_tree(self):
        release, original, _ = self.group(1, "rolled_back")
        docs = self.base / "docs" / "deployment"
        docs.mkdir(parents=True)
        (docs / "release-ref").symlink_to(release)
        original_lstat = Path.lstat

        def foreign_owner(p):
            actual = original_lstat(p)
            if p not in (docs, original):
                return actual
            fields = list(actual)
            fields[4] = actual.st_uid + 1
            return os.stat_result(fields)

        with patch.object(Path, "lstat", foreign_owner):
            with self.assertRaisesRegex(ValueError, "Unsafe deployment directory"):
                self.actions()
            original.rmdir()
            self.assertNotIn(release, self.actions())

    def test_symlink_escape_refused(self):
        target = self.base / "outside"
        target.mkdir()
        (target / "sentinel").write_text("safe")
        (self.base / ".releases" / ("b" * 40 + "-1-1")).symlink_to(target)
        with self.assertRaises(ValueError):
            self.actions()
        self.assertEqual((target / "sentinel").read_text(), "safe")


if __name__ == "__main__":
    unittest.main()
