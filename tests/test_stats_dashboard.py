import unittest

from rl.dashboard import format_line
from rl.netinfo import dashboard_banner, lan_ip
from rl.stats import TrainingStats


class StatsTests(unittest.TestCase):
    def test_hit_rate_returns_and_winners(self):
        st = TrainingStats(2)
        st.record_tick([1.0, -0.1], [{"swing": True, "hit": True}, {"swing": True, "miss": True}], [False, False])
        st.record_tick([10.0, -10.0], [{"win": True}, {"death": True}], [True, True], winners=["red"])
        self.assertAlmostEqual(st.hit_pct, 50.0)
        self.assertAlmostEqual(st.win_pct, 100.0)
        self.assertAlmostEqual(st.mean_reward, (11.0 + -10.1) / 2)
        self.assertEqual(st.total_env_steps, 4)
        self.assertEqual(st.episodes, 1)

    def test_timeouts_and_stalemates_do_not_count(self):
        st = TrainingStats(1)
        st.record_tick([0.0], [{}], [True], winners=[None, None])
        self.assertIsNone(st.win_rate)

    def test_empty_is_none(self):
        st = TrainingStats(1)
        self.assertIsNone(st.hit_pct)
        self.assertIsNone(st.win_pct)
        self.assertIsNone(st.mean_reward)

    def test_elo_moves_with_results_and_window_resets(self):
        st = TrainingStats(1, win_window=100, elo_start=1000, elo_k=16)
        st.set_opponent_rating(1000)
        st.record_result(True)
        self.assertAlmostEqual(st.elo, 1008.0)
        st.record_tick([0.0], [{}], [False], winners=["blue"])
        self.assertLess(st.elo, 1008.0)
        self.assertEqual(st.episodes, 2)
        st.reset_results()
        self.assertEqual(st.episodes, 0)
        self.assertIsNone(st.win_rate)


class DashboardTests(unittest.TestCase):
    def test_dashboard_line_is_single_line(self):
        line = format_line("Intel Arc iGPU (xpu)", 20, 20, "selfplay", 412.3, 3.21, 41.2, 55.0, watch=1, team_size=2)
        self.assertNotIn("\n", line)
        for token in ("Intel Arc iGPU (xpu)", "Arenas: 20/20", "Team: 2v2", "Steps/s", "Reward", "Hit", "Win", "Watch: A01"):
            self.assertIn(token, line)

    def test_banner(self):
        settings = {"viewer": {"port": 3001, "host": "0.0.0.0"}}
        banner = dashboard_banner(settings)
        self.assertIn("http://localhost:3001", banner)
        ip = lan_ip()
        if ip:
            self.assertIn(f"http://{ip}:3001", banner)
        self.assertNotIn("same Wi-Fi", dashboard_banner({"viewer": {"port": 3001, "host": "127.0.0.1"}}))


if __name__ == "__main__":
    unittest.main()
