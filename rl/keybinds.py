"""Minecraft keybinds for Screen Control: find the player's options.txt and map the bound keys.

`python -m rl.keybinds` prints the detected map as JSON (the dashboard's Screen Control panel shows it).
`python -m rl.keybinds --fix-raw-input` turns `rawMouseInput:true` into `rawMouseInput:false` in that options.txt (atomic write, the
original kept once as options.txt.mcrl-backup) and prints {"ok", "changed", "path", "backup"} as JSON (dashboard: Fix Raw Input in
options.txt). Minecraft rewrites options.txt when it closes, so close it first (or it re-saves Raw Input ON).
Only the standard library is used, so this is cheap to import and runs on every OS; the clean defaults
are used when no options.txt exists.

options.txt lines look like `key_key.forward:key.keyboard.w` and `mouseSensitivity:0.5`. `rawMouseInput:true` (Options >
Controls > Mouse Settings > Raw Input) is reported as `raw_mouse_input`: the dashboard then warns to turn Raw Input OFF.
"""
from __future__ import annotations

import glob
import json
import os
import sys
from pathlib import Path

# action -> (options.txt key, default binding, label). Hotbar 1 = sword, 2 = axe in the shipped kits.
ACTIONS = [
    ("forward", "key_key.forward", "key.keyboard.w", "Move forward"),
    ("back", "key_key.back", "key.keyboard.s", "Move back"),
    ("left", "key_key.left", "key.keyboard.a", "Strafe left"),
    ("right", "key_key.right", "key.keyboard.d", "Strafe right"),
    ("jump", "key_key.jump", "key.keyboard.space", "Jump"),
    ("sprint", "key_key.sprint", "key.keyboard.left.control", "Sprint"),
    ("sneak", "key_key.sneak", "key.keyboard.left.shift", "Sneak"),
    ("attack", "key_key.attack", "key.mouse.left", "Attack"),
    ("use", "key_key.use", "key.mouse.right", "Use / shield"),
] + [(f"slot{n}", f"key_key.hotbar.{n}", f"key.keyboard.{n}", f"Hotbar {n}") for n in range(1, 10)]
DEFAULT_SENSITIVITY = 0.5
EXT = 0xE000  # scan codes with this bit need the "extended key" flag

# Set-1 scan codes (hardware codes work with GLFW) for GLFW key names `key.keyboard.<name>`.
_ROWS = {"q": 0x10, "w": 0x11, "e": 0x12, "r": 0x13, "t": 0x14, "y": 0x15, "u": 0x16, "i": 0x17, "o": 0x18, "p": 0x19,
         "a": 0x1E, "s": 0x1F, "d": 0x20, "f": 0x21, "g": 0x22, "h": 0x23, "j": 0x24, "k": 0x25, "l": 0x26,
         "z": 0x2C, "x": 0x2D, "c": 0x2E, "v": 0x2F, "b": 0x30, "n": 0x31, "m": 0x32}
SCAN = dict(_ROWS)
SCAN.update({str(d % 10): 0x02 + d - 1 for d in range(1, 11)})
SCAN.update({f"f{n}": 0x3B + n - 1 for n in range(1, 11)})
SCAN.update({"f11": 0x57, "f12": 0x58, "space": 0x39, "tab": 0x0F, "enter": 0x1C, "backspace": 0x0E, "caps.lock": 0x3A,
             "left.shift": 0x2A, "right.shift": 0x36, "left.control": 0x1D, "right.control": EXT | 0x1D,
             "left.alt": 0x38, "right.alt": EXT | 0x38, "grave.accent": 0x29, "minus": 0x0C, "equal": 0x0D,
             "left.bracket": 0x1A, "right.bracket": 0x1B, "semicolon": 0x27, "apostrophe": 0x28, "comma": 0x33,
             "period": 0x34, "slash": 0x35, "backslash": 0x2B, "up": EXT | 0x48, "down": EXT | 0x50,
             "left": EXT | 0x4B, "right": EXT | 0x4D, "insert": EXT | 0x52, "delete": EXT | 0x53, "home": EXT | 0x47,
             "end": EXT | 0x4F, "page.up": EXT | 0x49, "page.down": EXT | 0x51})
MOUSE = {"left": "left", "right": "right", "middle": "middle", "4": "x1", "5": "x2"}


def _display(binding: str) -> str:
    kind, _, name = binding.partition(".")
    rest = name.split(".", 1)[1] if "." in name else name
    if binding.startswith("key.mouse."):
        return {"left": "Left Mouse", "right": "Right Mouse", "middle": "Middle Mouse"}.get(rest, f"Mouse {rest}")
    if binding.startswith("key.keyboard."):
        return " ".join(w.capitalize() if len(w) > 1 else w.upper() for w in rest.split("."))
    return binding


def resolve(binding: str):
    """'key.keyboard.w' -> ('key', 0x11); 'key.mouse.left' -> ('mouse', 'left'); None if it cannot be sent."""
    if binding.startswith("key.keyboard."):
        scan = SCAN.get(binding[len("key.keyboard."):])
        return ("key", scan) if scan is not None else None
    if binding.startswith("key.mouse."):
        button = MOUSE.get(binding[len("key.mouse."):])
        return ("mouse", button) if button else None
    return None


def parse_options(text: str) -> dict:
    out = {}
    for line in text.splitlines():
        key, sep, value = line.strip().partition(":")
        if sep and key:
            out[key] = value.strip()
    return out


def build_keymap(options: dict | None = None) -> dict:
    """The bindings the controller uses: {actions: {name: {binding, display, label, input}}, sensitivity}."""
    options = options or {}
    actions = {}
    for name, opt, default, label in ACTIONS:
        binding = options.get(opt) or default
        if binding == "key.keyboard.unknown":
            binding = default
        actions[name] = {"binding": binding, "display": _display(binding), "label": label, "input": resolve(binding)}
    try:
        sens = float(options.get("mouseSensitivity", DEFAULT_SENSITIVITY))
    except ValueError:
        sens = DEFAULT_SENSITIVITY
    try:
        gui = max(0, int(float(options.get("guiScale", 0))))  # 0 = Auto
    except ValueError:
        gui = 0
    return {"actions": actions, "sensitivity": min(1.0, max(0.0, sens)), "fov": parse_fov(options.get("fov")),
            "raw_mouse_input": raw_mouse_input(options), "gui_scale": gui, "fov_effect": parse_fov_effect(options.get("fovEffectScale"))}


def parse_fov_effect(value) -> float:
    """options.txt `fovEffectScale` (Accessibility > FOV Effects, 0-1): how much sprinting widens the FOV; 1.0 by default."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 1.0
    return min(1.0, max(0.0, v)) if v == v else 1.0


def raw_mouse_input(options: dict | None) -> bool:
    """True when options.txt has `rawMouseInput:true` (Minecraft's Raw Input). Missing / unreadable = False (no warning)."""
    return str((options or {}).get("rawMouseInput", "")).strip().lower() == "true"


def parse_fov(value) -> float:
    """Vertical FOV in degrees from options.txt `fov` (30-110 degrees, or the older 0-1 slider value); 70 by default."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return 70.0
    if 30.0 <= v <= 110.0:
        return v
    return 30.0 + 80.0 * v if 0.0 < v <= 1.0 else 70.0


def candidate_dirs(env=None, home=None, platform=None) -> list[Path]:
    """Directories that may hold options.txt: vanilla / Fabric, Lunar Client and the popular launchers' instances."""
    env = os.environ if env is None else env
    home = Path(home or Path.home())
    platform = platform or sys.platform
    dirs: list[str] = []
    if platform.startswith("win"):
        appdata = Path(env.get("APPDATA") or home / "AppData" / "Roaming")
        dirs += [appdata / ".minecraft", home / ".lunarclient" / "profiles" / "*" / "*", home / ".lunarclient" / "offline" / "*",
                 appdata / "PrismLauncher" / "instances" / "*" / "*minecraft", appdata / "PolyMC" / "instances" / "*" / "*minecraft",
                 appdata / "MultiMC" / "instances" / "*" / "*minecraft", appdata / "com.modrinth.theseus" / "profiles" / "*",
                 home / "curseforge" / "minecraft" / "Instances" / "*"]
    elif platform == "darwin":
        sup = home / "Library" / "Application Support"
        dirs += [sup / "minecraft", home / ".lunarclient" / "profiles" / "*" / "*", sup / "PrismLauncher" / "instances" / "*" / "*minecraft",
                 sup / "com.modrinth.theseus" / "profiles" / "*"]
    else:
        dirs += [home / ".minecraft", home / ".lunarclient" / "profiles" / "*" / "*", home / ".local" / "share" / "PrismLauncher" / "instances" / "*" / "*minecraft",
                 home / ".var" / "app" / "org.prismlauncher.PrismLauncher" / "data" / "PrismLauncher" / "instances" / "*" / "*minecraft",
                 home / ".local" / "share" / "com.modrinth.theseus" / "profiles" / "*"]
    found: list[Path] = []
    for d in dirs:
        found += [Path(p) for p in glob.glob(str(d))]
    return found


def find_options(override: str | None = None, env=None, home=None, platform=None) -> Path | None:
    """options.txt to use: the override (settings screen.options_path / MCRL_OPTIONS_TXT), else the most recently used one."""
    env = os.environ if env is None else env
    forced = override or env.get("MCRL_OPTIONS_TXT")
    if forced:
        p = Path(forced).expanduser()
        return p if p.is_file() else None
    files = [d / "options.txt" for d in candidate_dirs(env, home, platform) if (d / "options.txt").is_file()]
    return max(files, key=lambda f: f.stat().st_mtime) if files else None


def load_keybinds(settings: dict | None = None, env=None, home=None, platform=None) -> dict:
    """Detected keymap plus where it came from. Never raises: a missing or unreadable file means clean defaults."""
    sc = (settings or {}).get("screen", {})
    path = None
    options: dict = {}
    if sc.get("use_options_txt", True):
        path = find_options(sc.get("options_path") or None, env, home, platform)
        if path:
            try:
                options = parse_options(path.read_text(encoding="utf-8", errors="replace"))
            except OSError:
                path, options = None, {}
    keymap = build_keymap(options)
    keymap.update({"found": path is not None, "path": str(path) if path else None})
    return keymap


def describe(keymap: dict) -> dict:
    """JSON-safe view for the dashboard."""
    return {"found": keymap["found"], "path": keymap["path"], "sensitivity": keymap["sensitivity"],
            "raw_mouse_input": bool(keymap.get("raw_mouse_input")),
            "keys": [{"action": a, "label": v["label"], "binding": v["binding"], "display": v["display"], "supported": v["input"] is not None}
                     for a, v in keymap["actions"].items()]}


BACKUP_SUFFIX = ".mcrl-backup"


def fix_raw_input(path) -> dict:
    """Set `rawMouseInput:false` in options.txt (only that line; every other byte is kept). Atomic: temp file + fsync + rename;
    the untouched original is copied once to options.txt.mcrl-backup. Returns {ok, changed, path, backup}; ok False + error when
    the file is missing or unwritable. A file without the line (or already false) is left alone (changed False)."""
    p = Path(path) if path else None
    if p is None or not p.is_file():
        return {"ok": False, "changed": False, "path": str(p) if p else None, "error": "Minecraft options.txt not found"}
    try:
        raw = p.read_bytes()
        text = raw.decode("utf-8", errors="surrogateescape")
        lines = text.splitlines(keepends=True)
        changed = False
        for i, line in enumerate(lines):
            key, sep, value = line.partition(":")
            if sep and key.strip() == "rawMouseInput" and value.strip().lower() == "true":
                end = line[len(line.rstrip("\r\n")):]
                lines[i] = f"{key}:false{end}"
                changed = True
        backup = p.with_name(p.name + BACKUP_SUFFIX)
        if not changed:
            return {"ok": True, "changed": False, "path": str(p), "backup": str(backup) if backup.exists() else None}
        if not backup.exists():
            backup.write_bytes(raw)
        tmp = p.with_name(f".{p.name}.{os.getpid()}.tmp")
        with open(tmp, "wb") as fh:
            fh.write("".join(lines).encode("utf-8", errors="surrogateescape"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, p)
        return {"ok": True, "changed": True, "path": str(p), "backup": str(backup)}
    except OSError as exc:
        return {"ok": False, "changed": False, "path": str(p), "error": f"could not write options.txt: {exc}"}


def main(argv=None) -> None:
    argv = sys.argv[1:] if argv is None else argv
    try:
        from rl.config import load_settings
        settings = load_settings()
    except Exception:
        settings = {}
    if "--fix-raw-input" in argv:
        sc = settings.get("screen", {})
        print(json.dumps(fix_raw_input(find_options(sc.get("options_path") or None))))
        return
    print(json.dumps(describe(load_keybinds(settings))))


if __name__ == "__main__":
    main()
