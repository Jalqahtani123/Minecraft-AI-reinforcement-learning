"""Config loading. Dependency-free so it can be unit-tested without torch."""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"
# Fallback when a settings dict has no "reaction_delay_ticks": the shipped default (config/settings.default.json),
# 1 tick = 50 ms of simulated ping, part of the "Best Optimization (Recommended)" tuning.
DEFAULT_REACTION_DELAY_TICKS = 1


def _merge_missing(local: dict, defaults: dict) -> int:
    """Add keys of `defaults` that `local` lacks (recursively); user values always win."""
    added = 0
    for key, value in defaults.items():
        if key not in local or (isinstance(value, dict) and not isinstance(local[key], dict)):
            local[key] = json.loads(json.dumps(value))  # missing, or a section replaced by null / a number / a list: its defaults
            added += 1
        elif isinstance(value, dict):
            added += _merge_missing(local[key], value)
    return added


def write_json_atomic(path: Path, data) -> None:
    """2-space JSON written to a temp file in the same folder, then renamed over `path` (readers never see half a file)."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2)
            fh.write("\n")
            fh.flush()
            os.fsync(fh.fileno())  # on disk before the rename (a crash leaves the old file or the new one)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


def read_json(path: Path, default=None):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _object(path: Path):
    data = read_json(path)
    return data if isinstance(data, dict) else None


def repair_config(directory: Path | None = None) -> None:
    """Recreate a missing / corrupted config/*.default.json (and the local copies) from the defaults that bot/defaults.js embeds in
    code - the single canonical copy (a corrupted file is kept as <name>.broken). Never raises: Node.js is a hard requirement of the
    project, and without it the files are simply read as they are."""
    node = shutil.which("node")
    script = ROOT / "bot" / "defaults.js"
    if node and script.is_file():
        try:
            subprocess.run([node, str(script), str(directory or CONFIG_DIR)], capture_output=True, timeout=60, check=False,
                           env={**os.environ, "VEXBOT_ROOT": str(ROOT)})
        except (OSError, subprocess.SubprocessError):
            pass


def ensure_local_config() -> None:
    """config/settings.json and rewards.json are local copies of the tracked *.default.json files (self-healing: a missing default
    file is recreated by bot/defaults.js first; a corrupted local file is copied to <name>.broken before it is restored)."""
    names = ("settings", "rewards")
    if not all(_object(CONFIG_DIR / f"{n}.default.json") is not None for n in names):
        repair_config()
    for name in names:
        default = CONFIG_DIR / f"{name}.default.json"
        local = CONFIG_DIR / f"{name}.json"
        defaults = _object(default)
        if defaults is None:
            continue
        current = _object(local)
        if current is None:
            if local.exists():  # never destroy a hand-edited (but broken) file: keep a copy next to it
                shutil.copyfile(local, local.with_name(f"{local.name}.broken"))
            data = defaults
        elif _merge_missing(current, defaults):
            data = current
        else:
            continue
        write_json_atomic(local, data)


def load_json(name: str) -> dict:
    """config/<name> after the self-heal above; a folder that cannot be written falls back to the tracked defaults file."""
    ensure_local_config()
    data = _object(CONFIG_DIR / name)
    if data is None:
        data = _object(CONFIG_DIR / name.replace(".json", ".default.json"))
    if data is None:
        raise RuntimeError(f"config/{name} is missing and could not be recreated (is Node.js installed? run UPDATE_REPAIR.bat / ./update-repair.sh)")
    return data


def load_settings() -> dict:
    return load_json("settings.json")


def bridge_url(settings: dict) -> str:
    b = settings["bridge"]
    return f"ws://{b['host']}:{b['port']}"
