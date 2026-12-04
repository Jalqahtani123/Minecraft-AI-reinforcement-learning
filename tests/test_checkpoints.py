import tempfile
import unittest
from pathlib import Path

from rl.checkpoints import RollingCheckpoints


class FakeModel:
    def __init__(self, size):
        self.size = size

    def save(self, path):
        Path(path).write_bytes(b"x" * self.size)


class CheckpointTests(unittest.TestCase):
    def test_keeps_only_two_newest(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=10)
            for step in (100, 200, 300, 400, 500):
                ck.save(FakeModel(1000), step)
            steps = [s for s, _ in ck.list()]
            self.assertEqual(steps, [400, 500])
            self.assertEqual(ck.latest().name, "driftai_step_000000000500.zip")

    def test_size_cap_drops_oldest(self):
        with tempfile.TemporaryDirectory() as tmp:
            ck = RollingCheckpoints(tmp, max_checkpoints=2, max_total_mb=1)
            ck.save(FakeModel(700 * 1024), 1)
            ck.save(FakeModel(700 * 1024), 2)
            self.assertEqual([s for s, _ in ck.list()], [2])
            self.assertLessEqual(ck.total_bytes(), 1024 * 1024)

    def test_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIsNone(RollingCheckpoints(tmp).latest())


if __name__ == "__main__":
    unittest.main()
