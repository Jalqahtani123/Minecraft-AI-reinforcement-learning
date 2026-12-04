import tempfile
import unittest
from pathlib import Path

import os

from rl.checkpoints import LATEST, STARTER, RollingCheckpoints, clean_tag
from rl.config import load_settings


class FakeModel:
    def __init__(self, size):
        self.size = size

    def save(self, path):
        Path(path).write_bytes(b"x" * self.size)


class CheckpointTests(unittest.TestCase):
    def test_settings_cap(self):
        s = load_settings()["storage"]
        self.assertEqual(s["max_checkpoints"], 2)
        self.assertEqual(s["max_total_mb"], 10)

    def test_latest_is_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=10)
            for _ in range(5):
                ck.save_latest(FakeModel(1000))
            self.assertEqual([p.name for p in ck.list()], [LATEST])
            self.assertEqual(ck.latest().name, LATEST)
            self.assertFalse(any(p.name.endswith(".tmp.zip") for p in Path(tmp).iterdir()))

    def test_never_more_than_two_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=10)
            ck.save_latest(FakeModel(1000))
            for tag in ("a", "b", "c"):
                ck.save_tagged(FakeModel(1000), tag)
                self.assertLessEqual(len(ck.list()), 2)
            names = sorted(p.name for p in ck.list())
            self.assertEqual(names, ["driftai_c.zip", LATEST], "the newest tag survives, latest.zip is never pruned")

    def test_size_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=1)
            ck.save_latest(FakeModel(600 * 1024))
            ck.save_tagged(FakeModel(600 * 1024), "big")
            self.assertEqual([p.name for p in ck.list()], [LATEST])
            self.assertLessEqual(ck.total_bytes(), 1024 * 1024)

    def test_starter_brain_fallback_and_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=10)
            starter = Path(tmp) / STARTER
            starter.write_bytes(b"s" * 1000)
            os.utime(starter, (1, 1))  # shipped long ago
            self.assertEqual(ck.latest().name, STARTER, "first run loads the starter brain")
            ck.save_tagged(FakeModel(1000), "mine")
            self.assertEqual(ck.latest().name, "driftai_mine.zip", "your own checkpoint beats the starter")
            ck.save_latest(FakeModel(1000))
            self.assertEqual(ck.latest().name, LATEST)
            names = sorted(p.name for p in ck.list())
            self.assertEqual(names, ["driftai_mine.zip", LATEST], "starter pruned first: still max 2 files")

    def test_starter_counts_toward_the_cap(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / STARTER).write_bytes(b"s" * 1000)
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=10)
            ck.save_latest(FakeModel(1000))
            self.assertEqual(sorted(p.name for p in ck.list()), [LATEST, STARTER])
            self.assertEqual(ck.latest().name, LATEST)

    def test_meta_counts_and_tags(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp)
            self.assertIsNone(ck.latest())
            self.assertEqual(ck.read_meta(), {})
            ck.write_meta({"elo": 1234.5, "stage": "scripted_pvp_bot"})
            self.assertEqual(ck.read_meta()["elo"], 1234.5)
            self.assertGreater(ck.total_bytes(), 0)
        self.assertEqual(clean_tag("best run!"), "best-run")
        self.assertEqual(clean_tag("../../etc"), "etc")
        self.assertEqual(clean_tag(""), "manual")


if __name__ == "__main__":
    unittest.main()
