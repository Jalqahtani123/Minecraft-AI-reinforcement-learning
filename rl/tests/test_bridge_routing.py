"""Pushed events must never be mistaken for replies (a stray 'brain' / 'settings' / 'device' event used to desync the bridge)."""
import unittest

from rl.bridge import Bridge, BridgeError


class RoutingTests(unittest.TestCase):
    def test_every_node_push_type_is_an_event_and_every_reply_a_response(self):
        b = Bridge("ws://127.0.0.1:0")
        for t in ("mode", "skill", "resize", "command", "brain", "settings", "device", "something_new"):
            b.route({"type": t})
        for t in ("ack", "reset_all_result", "step_all_result", "ok"):
            b.route({"type": t, "results": []})
        self.assertEqual([e["type"] for e in b.drain_events()], ["mode", "skill", "resize", "command", "brain", "settings", "device", "something_new"])
        got = [b.recv(0.1)["type"] for _ in range(4)]
        self.assertEqual(got, ["ack", "reset_all_result", "step_all_result", "ok"])

    def test_error_reply_raises(self):
        b = Bridge("ws://127.0.0.1:0")
        b.route({"type": "error", "message": "boom"})
        with self.assertRaises(BridgeError):
            b.recv(0.1)


if __name__ == "__main__":
    unittest.main()
