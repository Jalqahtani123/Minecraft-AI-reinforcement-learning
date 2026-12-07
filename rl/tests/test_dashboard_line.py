"""Terminal dashboard line: Steps/s is never negative (a live brain switch resets the step counter)."""
import contextlib
import io
import unittest
from unittest import mock

from rl.dashboard import Dashboard


class StepsPerSecond(unittest.TestCase):
    def test_counter_reset_after_a_brain_switch_is_not_a_negative_rate(self):
        d = Dashboard("CPU", 2, interval=0.0)
        clock = [100.0]
        with mock.patch("rl.dashboard.time.time", lambda: clock[0]), contextlib.redirect_stdout(io.StringIO()):
            d.tick(9000)
            clock[0] += 1.0
            d.tick(1500, force=True)  # switched to a brain with fewer steps
        self.assertEqual(d.sps, 0.0)
        with mock.patch("rl.dashboard.time.time", lambda: clock[0] + 1.0), contextlib.redirect_stdout(io.StringIO()):
            d.tick(1600, force=True)
        self.assertAlmostEqual(d.sps, 100.0, places=3)


if __name__ == "__main__":
    unittest.main()
