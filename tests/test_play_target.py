import unittest

from rl.play_target import (PlayTarget, TargetError, choose_target, choose_team_size, lan_target,
                            parse_host_port, parse_port, parse_team_size, server_target)


def scripted(*answers):
    it = iter(answers)
    return lambda prompt: next(it)


class ParseTests(unittest.TestCase):
    def test_ports(self):
        self.assertEqual(parse_port("55916"), 55916)
        for bad in ("", "0", "65536", "abc", "-1", "25.5"):
            with self.assertRaises(TargetError):
                parse_port(bad)

    def test_host_port(self):
        self.assertEqual(parse_host_port("play.example.com:25570"), ("play.example.com", 25570))
        self.assertEqual(parse_host_port("play.example.com"), ("play.example.com", 25565))
        self.assertEqual(parse_host_port("[::1]:1234"), ("::1", 1234))
        for bad in ("", ":25565", "a:b", "::1"):
            with self.assertRaises(TargetError):
                parse_host_port(bad)

    def test_lan_is_always_localhost(self):
        t = lan_target("55916")
        self.assertEqual((t.host, t.port, t.microsoft), ("127.0.0.1", 55916, False))

    def test_node_args(self):
        args = server_target("mc.example.com:25565", microsoft=True).node_args()
        self.assertEqual(args[:4], ["--mode", "play", "--external", "--host"])
        self.assertIn("--microsoft", args)
        self.assertNotIn("--microsoft", lan_target("1000").node_args())


class MenuTests(unittest.TestCase):
    def run_menu(self, *answers):
        out = []
        return choose_target(scripted(*answers), out.append), out

    def test_singleplayer_retries_bad_port(self):
        t, out = self.run_menu("1", "oops", "55916", "")
        self.assertEqual(t, PlayTarget("127.0.0.1", 55916, False))
        t, out = self.run_menu("1", "55916", "y")
        self.assertEqual(t, PlayTarget("127.0.0.1", 55916, True), "LAN worlds can use a Microsoft login")
        self.assertTrue(any("[1] Singleplayer World (Open to LAN)" in str(l) for l in out))

    def test_multiplayer_with_microsoft(self):
        t, _ = self.run_menu("x", "2", "mc.example.com:25570", "y")
        self.assertEqual(t, PlayTarget("mc.example.com", 25570, True))

    def test_multiplayer_default_offline(self):
        t, _ = self.run_menu("2", "10.0.0.5", "")
        self.assertEqual(t, PlayTarget("10.0.0.5", 25565, False))


class TeamSizeTests(unittest.TestCase):
    def test_menu(self):
        quiet = lambda *a: None
        self.assertEqual(choose_team_size(scripted("1"), quiet), 1)
        self.assertEqual(choose_team_size(scripted(""), quiet), 1)  # Enter = 1v1
        self.assertEqual(choose_team_size(scripted("2"), quiet), 2)
        self.assertEqual(choose_team_size(scripted("3"), quiet), 3)
        self.assertEqual(choose_team_size(scripted("9", "4", "0", "11", "5v5"), quiet), 5)
        self.assertEqual(choose_team_size(scripted("4", "7"), quiet), 7)

    def test_parse(self):
        self.assertEqual(parse_team_size("4v4"), 4)
        self.assertEqual(parse_team_size(" 10 "), 10)
        for bad in ("0", "11", "2v3", "x", ""):
            with self.assertRaises(TargetError):
                parse_team_size(bad)

    def test_bots_reach_node(self):
        args = PlayTarget("127.0.0.1", 55916, False, 3).node_args()
        self.assertEqual(args[args.index("--bots") + 1], "3")
        self.assertEqual(PlayTarget("h", 1).bots, 1)


if __name__ == "__main__":
    unittest.main()
