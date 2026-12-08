"""Smart Swing Gate close-range fix (rl/swing_gate.py, mirror of bot/mechanics.js swingGate) and the 1v1 Match native reaction
delay (rl/match.py match_delay_ticks). scripts/tests/swing-gate-close.test.js checks JS / Python parity on random cases."""
import math
import unittest

from rl.swing_gate import (CLOSE_RANGE, capsule_aim, effective_cone, effective_min_charge, look_dir, ray_hits_capsule,
                           swing_gate)

COMBAT = {"smart_swing_gate": True, "max_swing_reach": 3.15, "swing_aim_cone_deg": 20, "min_attack_charge": 0.9}


class SwingGateTest(unittest.TestCase):
    def test_adaptive_cone(self):
        self.assertEqual(CLOSE_RANGE["extra_deg"], 16.0)
        self.assertEqual(effective_cone(20, 3.0), 20)
        self.assertEqual(effective_cone(20, 2.2), 20)
        self.assertAlmostEqual(effective_cone(20, 1.4), 28)
        self.assertAlmostEqual(effective_cone(20, 0.6), 36)
        self.assertAlmostEqual(effective_cone(20, 0.1), 36)
        self.assertEqual(swing_gate({"dist": 2.8, "yawErrDeg": 30, "charge": 1}, COMBAT), (False, "off_aim"))
        self.assertEqual(swing_gate({"dist": 1.0, "yawErrDeg": 30, "charge": 1}, COMBAT), (True, None))
        self.assertEqual(swing_gate({"dist": 5.0, "charge": 1}, COMBAT), (False, "out_of_reach"))
        self.assertEqual(swing_gate({"dist": 9, "charge": 0.1}, {**COMBAT, "smart_swing_gate": False}), (True, None))

    def test_charge_grace(self):
        self.assertEqual(effective_min_charge(0.9, 1.5, 2), 0.85)
        self.assertEqual(effective_min_charge(0.9, 1.5, 1), 0.9)
        self.assertEqual(effective_min_charge(0.9, 2.5, 5), 0.9)
        self.assertEqual(swing_gate({"dist": 1.5, "charge": 0.87, "onTargetTicks": 2}, COMBAT), (True, None))
        self.assertEqual(swing_gate({"dist": 1.5, "charge": 0.87, "onTargetTicks": 1}, COMBAT), (False, "charging"))
        self.assertEqual(swing_gate({"dist": 1.5, "charge": 0.5, "shieldBreak": True}, COMBAT), (True, None))

    def test_capsule_point_blank_and_signed_pitch(self):
        for d in (0.6, 0.8, 1.0, 2.0, 3.0):
            self.assertEqual(capsule_aim((0, 100, 0), 0.0, 0.0, (0, 100, -d)), (0.0, 0.0))
            self.assertIsNotNone(ray_hits_capsule((0, 101.62, 0), look_dir(0, 0), (0, 100, -d), 3.15))
        self.assertGreater(capsule_aim((0, 100, 0), 0.0, 0.0, (0, 103, -2.5))[1], 0)  # enemy above: look up
        self.assertLess(capsule_aim((0, 100, 0), 0.0, 0.0, (0, 96, -2.5))[1], 0)  # enemy below: look down
        self.assertIsNone(ray_hits_capsule((0, 101.62, 0), look_dir(0, 0), (0, 100, -5), 3.15))
        yaw, _ = capsule_aim((0, 100, 0), 0.0, 0.0, (-3, 100, -3))
        self.assertTrue(0 < yaw < math.pi / 4)


class MatchDelayTest(unittest.TestCase):
    def test_native_tick_unless_overridden(self):
        from rl.match import match_delay_ticks

        self.assertEqual(match_delay_ticks({}, {"reaction_delay_ticks": 1}), 0)
        self.assertEqual(match_delay_ticks({}, {"reaction_delay_ticks": 1, "match": {"reaction_delay_ticks": 2}}), 2)
        self.assertEqual(match_delay_ticks({"reaction_delay_ticks": 1}, {"match": {"reaction_delay_ticks": 2}}), 1)
        self.assertEqual(match_delay_ticks({"reaction_delay_ticks": 9}, {}), 3)
        self.assertEqual(match_delay_ticks({"reaction_delay_ticks": "x"}, {"match": {"reaction_delay_ticks": None}}), 0)


if __name__ == "__main__":
    unittest.main()
