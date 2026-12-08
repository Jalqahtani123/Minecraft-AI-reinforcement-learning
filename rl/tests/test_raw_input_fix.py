"""Fix Raw Input in options.txt (rl/keybinds.py fix_raw_input): only the rawMouseInput line changes, atomic, original backed up."""
import json
import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from rl.keybinds import BACKUP_SUFFIX, fix_raw_input, load_keybinds, main

OPTIONS = "version:4189\r\nmouseSensitivity:0.25\r\nrawMouseInput:true\r\nkey_key.attack:key.mouse.left\r\n"


class FixRawInput(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "options.txt"
        self.path.write_bytes(OPTIONS.encode())

    def tearDown(self):
        self.tmp.cleanup()

    def test_turns_raw_input_off_and_keeps_every_other_byte(self):
        r = fix_raw_input(self.path)
        self.assertTrue(r["ok"])
        self.assertTrue(r["changed"])
        self.assertEqual(self.path.read_bytes(), OPTIONS.replace("rawMouseInput:true", "rawMouseInput:false").encode())
        backup = Path(r["backup"])
        self.assertEqual(backup.name, "options.txt" + BACKUP_SUFFIX)
        self.assertEqual(backup.read_bytes(), OPTIONS.encode(), "the original is kept")
        km = load_keybinds({"screen": {"options_path": str(self.path)}})
        self.assertFalse(km["raw_mouse_input"])
        self.assertEqual([p.name for p in Path(self.tmp.name).iterdir() if p.name.endswith(".tmp")], [], "no temp file left")

    def test_already_off_changes_nothing_and_the_first_backup_is_never_overwritten(self):
        fix_raw_input(self.path)
        again = fix_raw_input(self.path)
        self.assertTrue(again["ok"])
        self.assertFalse(again["changed"])
        self.path.write_text("rawMouseInput:true\n")
        fix_raw_input(self.path)
        self.assertEqual((Path(self.tmp.name) / ("options.txt" + BACKUP_SUFFIX)).read_bytes(), OPTIONS.encode())

    def test_missing_file(self):
        r = fix_raw_input(Path(self.tmp.name) / "nope.txt")
        self.assertFalse(r["ok"])
        self.assertIn("not found", r["error"])
        self.assertFalse(fix_raw_input(None)["ok"])

    def test_cli_prints_json(self):
        buf = io.StringIO()
        with mock.patch.dict(os.environ, {"MCRL_OPTIONS_TXT": str(self.path)}), redirect_stdout(buf):
            main(["--fix-raw-input"])
        out = json.loads(buf.getvalue().strip().splitlines()[-1])
        self.assertTrue(out["ok"] and out["changed"])


if __name__ == "__main__":
    unittest.main()
