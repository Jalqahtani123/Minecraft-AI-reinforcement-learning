import io
import unittest
from unittest import mock

from rl.terminal import CommandError, Terminal, normalize_event, parse_command


class FakeBridge:
    def __init__(self, events):
        self.events = list(events)

    def drain_events(self):
        out, self.events = self.events, []
        return out


class ParseTests(unittest.TestCase):
    def test_commands(self):
        self.assertEqual(parse_command("save"), ("save", None))
        self.assertEqual(parse_command("save best_v2"), ("save", "best_v2"))
        self.assertEqual(parse_command("  PAUSE "), ("pause", None))
        self.assertEqual(parse_command("resume"), ("resume", None))
        self.assertEqual(parse_command("duel"), ("duel", None))
        self.assertEqual(parse_command("train"), ("train", None))
        self.assertEqual(parse_command("watch 7"), ("watch", 7))
        self.assertEqual(parse_command("kit Sword"), ("kit", "sword"))
        self.assertEqual(parse_command("kit axe"), ("kit", "axe"))
        self.assertEqual(parse_command("kit full"), ("kit", "utility"))
        self.assertEqual(parse_command("team 3"), ("team", 3))
        self.assertEqual(parse_command("status"), ("status", None))
        for alias in ("quit", "exit", "q", "stop"):
            self.assertEqual(parse_command(alias), ("quit", None))
        self.assertIsNone(parse_command("   "))

    def test_errors(self):
        for bad in ("dance", "watch", "watch zero", "watch 0", "kit mace", "team 11", "team 0", "team"):
            with self.assertRaises(CommandError, msg=bad):
                parse_command(bad)

    def test_pushed_events(self):
        self.assertEqual(normalize_event({"type": "command", "cmd": "team", "arg": "2"}), ("team", 2))
        self.assertEqual(normalize_event({"type": "command", "cmd": "kit", "arg": "axe_shield"}), ("kit", "axe"))
        self.assertEqual(normalize_event({"type": "command", "cmd": "pause", "arg": None}), ("pause", None))
        self.assertIsNone(normalize_event({"type": "command", "cmd": "rm", "arg": "-rf"}))


class TerminalTests(unittest.TestCase):
    def make(self):
        return Terminal(read_stdin=False, install_sigint=False, out=io.StringIO())

    def test_feed_and_poll_merge_sources(self):
        t = self.make()
        t.feed("save mytag")
        t.feed("bogus")  # printed, not queued
        t.feed("help")  # printed, not queued
        bridge = FakeBridge([
            {"type": "command", "cmd": "duel", "arg": None, "source": "dashboard"},
            {"type": "skill", "value": 5},
            {"type": "command", "cmd": "nope", "arg": None},
        ])
        cmds, other = t.poll(bridge)
        self.assertEqual(cmds, [("duel", None, "dashboard"), ("save", "mytag", "terminal")])
        self.assertEqual(other, [{"type": "skill", "value": 5}])
        self.assertIn("unknown command", t.out.getvalue())
        self.assertEqual(t.poll(None), ([], []))

    def test_quit_sets_stop_flag(self):
        t = self.make()
        t.poll(FakeBridge([{"type": "command", "cmd": "quit", "arg": None, "source": "dashboard"}]))
        self.assertTrue(t.stop_requested.is_set())

    def test_first_ctrl_c_saves_second_forces(self):
        t = self.make()
        with mock.patch("rl.terminal.os._exit") as hard_exit:
            t._on_sigint()
            self.assertTrue(t.stop_requested.is_set())
            self.assertEqual(t.poll(None)[0], [("quit", None, "ctrl+c")])
            hard_exit.assert_not_called()
            self.assertIn("saving models/latest.zip", t.out.getvalue())
            t._on_sigint()
            hard_exit.assert_called_once_with(1)


if __name__ == "__main__":
    unittest.main()
