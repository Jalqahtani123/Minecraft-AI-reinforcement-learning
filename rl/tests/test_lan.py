import tempfile
import unittest
from pathlib import Path

from rl.lan import detect_lan, lan_port_from_log


class Lan(unittest.TestCase):
    def test_newest_announced_port_and_closed_worlds(self):
        log = "[12:00:01] [Server thread/INFO]: Started serving on 51234\n[12:30:00] [Render thread/INFO]: Stopping server\n[12:31:00] [Server thread/INFO]: Started serving on 60001\n"
        self.assertEqual(lan_port_from_log(log), 60001)
        self.assertEqual(lan_port_from_log("[x]: Local game hosted on port 25999\n"), 25999)
        self.assertIsNone(lan_port_from_log("[x]: Started serving on 51234\n[x]: Stopping server\n"))
        self.assertIsNone(lan_port_from_log("nothing here"))

    def test_detect_from_the_instance_next_to_options_txt(self):
        with tempfile.TemporaryDirectory() as d:
            mc = Path(d)
            (mc / "options.txt").write_text("")
            self.assertIsNone(detect_lan(mc / "options.txt"))
            (mc / "logs").mkdir()
            (mc / "logs" / "latest.log").write_text("[x]: Started serving on 40404\n")
            self.assertEqual(detect_lan(mc / "options.txt"), {"host": "127.0.0.1", "port": 40404})
            self.assertIsNone(detect_lan(None))


if __name__ == "__main__":
    unittest.main()
