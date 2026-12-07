"""options.txt discovery / parsing and the Screen Control controller driven by the player's own bindings."""
import json
import os
import tempfile
import unittest
from pathlib import Path

from rl.keybinds import EXT, build_keymap, describe, detect_player, find_options, load_keybinds, parse_options, resolve
from rl.screen_control import ScreenController

OPTIONS = """version:4189
mouseSensitivity:0.25
key_key.attack:key.mouse.left
key_key.use:key.mouse.right
key_key.forward:key.keyboard.up
key_key.left:key.keyboard.j
key_key.back:key.keyboard.down
key_key.right:key.keyboard.l
key_key.jump:key.keyboard.right.alt
key_key.sprint:key.keyboard.r
key_key.sneak:key.keyboard.left.shift
key_key.hotbar.1:key.keyboard.f
key_key.hotbar.2:key.mouse.middle
key_key.hotbar.3:key.keyboard.unknown
"""


class Backend:
    def __init__(self, title="Minecraft 1.21.11", f8=()):
        self.events, self.title, self.f8 = [], title, list(f8)

    def key(self, scan, down):
        self.events.append(("key", scan, down))

    def button(self, which, down):
        self.events.append(("mouse", which, down))

    def move(self, dx, dy):
        self.events.append(("move", dx, dy))

    def f8_pressed(self):
        return bool(self.f8.pop(0)) if self.f8 else False

    def foreground_title(self):
        return self.title


def settings():
    from rl.config import load_settings
    return load_settings()


class Parsing(unittest.TestCase):
    def test_parse_and_map_every_bound_key(self):
        km = build_keymap(parse_options(OPTIONS))
        a = km["actions"]
        self.assertEqual(a["forward"]["input"], ("key", EXT | 0x48))  # arrow up is an extended key
        self.assertEqual(a["left"]["input"], ("key", 0x24))
        self.assertEqual(a["jump"]["input"], ("key", EXT | 0x38))
        self.assertEqual(a["sprint"]["input"], ("key", 0x13))
        self.assertEqual(a["sneak"]["input"], ("key", 0x2A))
        self.assertEqual(a["attack"]["input"], ("mouse", "left"))
        self.assertEqual(a["use"]["input"], ("mouse", "right"))
        self.assertEqual(a["slot1"]["input"], ("key", 0x21))
        self.assertEqual(a["slot2"]["input"], ("mouse", "middle"))
        self.assertEqual(a["slot3"]["binding"], "key.keyboard.3", "an unbound ('unknown') key falls back to the default")
        self.assertEqual([k for k in a if k.startswith("slot")], [f"slot{n}" for n in range(1, 10)])
        self.assertAlmostEqual(km["sensitivity"], 0.25)
        self.assertEqual(a["forward"]["display"], "Up")

    def test_clean_defaults_without_options(self):
        km = build_keymap()
        self.assertEqual(km["actions"]["forward"]["binding"], "key.keyboard.w")
        self.assertEqual(km["actions"]["jump"]["display"], "Space")
        self.assertEqual(km["actions"]["sprint"]["binding"], "key.keyboard.left.control")
        self.assertEqual(km["sensitivity"], 0.5)
        self.assertIsNone(resolve("key.keyboard.nonsense"))

    def test_finds_options_per_platform_and_picks_the_newest(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            appdata = home / "AppData" / "Roaming"
            vanilla = appdata / ".minecraft"
            lunar = home / ".lunarclient" / "profiles" / "lunar" / "1.21"
            fabric = appdata / "PrismLauncher" / "instances" / "Fabric 1.21" / ".minecraft"
            for p, mtime in ((vanilla, 100), (lunar, 300), (fabric, 200)):
                p.mkdir(parents=True)
                (p / "options.txt").write_text("mouseSensitivity:0.1\n")
                os.utime(p / "options.txt", (mtime, mtime))
            env = {"APPDATA": str(appdata)}
            self.assertEqual(find_options(None, env, home, "win32"), lunar / "options.txt")
            os.utime(vanilla / "options.txt", (900, 900))
            self.assertEqual(find_options(None, env, home, "win32"), vanilla / "options.txt")
            self.assertIsNone(find_options(None, {"APPDATA": str(home / "none")}, home / "empty", "win32"))
            (home / ".minecraft").mkdir()
            (home / ".minecraft" / "options.txt").write_text(OPTIONS)
            self.assertEqual(find_options(None, {}, home, "linux"), home / ".minecraft" / "options.txt")
            mac = home / "Library" / "Application Support" / "minecraft"
            mac.mkdir(parents=True)
            (mac / "options.txt").write_text(OPTIONS)
            self.assertEqual(find_options(None, {}, home, "darwin"), mac / "options.txt")
            self.assertEqual(find_options(str(mac / "options.txt"), {}, home, "linux"), mac / "options.txt")

    def test_load_describe_and_player_detection(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d)
            mc = home / ".minecraft"
            mc.mkdir()
            (mc / "options.txt").write_text(OPTIONS)
            (mc / "launcher_accounts.json").write_text(json.dumps({"accounts": {"x": {"minecraftProfile": {"name": "Steve_1"}}}}))
            km = load_keybinds({"screen": {}}, {}, home, "linux")
            self.assertTrue(km["found"])
            self.assertEqual(km["player"], "Steve_1")
            info = describe(km)
            self.assertEqual(info["path"], str(mc / "options.txt"))
            self.assertEqual(len(info["keys"]), 18)
            json.dumps(info)  # JSON-safe for the dashboard
            off = load_keybinds({"screen": {"use_options_txt": False}}, {}, home, "linux")
            self.assertFalse(off["found"])
            self.assertEqual(detect_player(None, {}, home / "nothing", "linux"), None)
        km = load_keybinds({}, {}, Path("/nonexistent-home"), "linux")
        self.assertFalse(km["found"])
        self.assertEqual(km["actions"]["attack"]["binding"], "key.mouse.left")


class Controller(unittest.TestCase):
    def make(self, backend, active=True, text=OPTIONS):
        km = build_keymap(parse_options(text))
        km.update(found=True, path="options.txt", player=None)
        return ScreenController(settings(), backend, clock=lambda: 1000.0, countdown_s=0, keymap=km, active=active)

    def action(self, **kw):
        a = [0] * 9
        a[5] = a[6] = 0
        for k, v in kw.items():
            a[int(k[1:])] = v
        return a

    def test_uses_the_players_own_keys(self):
        b = Backend()
        c = self.make(b)
        env = settings()["env"]
        mid_yaw, mid_pitch = env["yaw_bins_deg"].index(0) if 0 in env["yaw_bins_deg"] else 0, env["pitch_bins_deg"].index(0) if 0 in env["pitch_bins_deg"] else 0
        c.apply(self.action(a0=1, a1=1, a2=1, a3=1, a4=1, a5=mid_yaw, a6=mid_pitch, a7=0))
        downs = {(k, s) for k, s, d in b.events if k == "key" and d}
        self.assertIn(("key", EXT | 0x48), downs)   # forward = Up arrow
        self.assertIn(("key", 0x24), downs)         # left = J
        self.assertIn(("key", EXT | 0x38), downs)   # jump = Right Alt
        self.assertIn(("key", 0x13), downs)         # sprint = R
        self.assertIn(("mouse", "left", True), b.events)
        self.assertNotIn(("key", 0x11), downs, "the default W is not pressed when forward is rebound")

    def test_f8_toggles_start_and_stop_and_releases_everything(self):
        b = Backend(f8=[1, 1, 0])
        c = self.make(b, active=False)
        self.assertIn("standby", c.status())
        c.apply(self.action(a0=1))
        self.assertEqual(b.events, [], "standby presses nothing")
        self.assertEqual(c.poll_hotkey(), "started")
        self.assertTrue(c.active)
        c.apply(self.action(a0=1, a7=1))
        self.assertTrue(c.held)
        self.assertEqual(c.poll_hotkey(), "stopped")
        self.assertFalse(c.active)
        self.assertFalse(c.held)
        self.assertFalse(c.right_down)
        ups = [e for e in b.events if e[-1] is False]
        self.assertIn(("key", EXT | 0x48, False), ups)
        self.assertIn(("mouse", "right", False), ups)
        n = len(b.events)
        c.apply(self.action(a0=1))
        self.assertEqual(len(b.events), n, "after the second F8 nothing is sent: manual control")
        self.assertIsNone(c.poll_hotkey())

    def test_f8_does_not_start_while_minecraft_is_not_focused(self):
        b = Backend(title="Notepad", f8=[1])
        c = self.make(b, active=False)
        self.assertIsNone(c.poll_hotkey())
        self.assertFalse(c.active)

    def test_sensitivity_comes_from_options_txt(self):
        low = self.make(Backend(), text="mouseSensitivity:0.0\n")
        high = self.make(Backend(), text="mouseSensitivity:1.0\n")
        self.assertGreater(low.cpd, high.cpd)


if __name__ == "__main__":
    unittest.main()
