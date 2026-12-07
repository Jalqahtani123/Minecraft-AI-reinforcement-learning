"""Config loading. Dependency-free so it can be unit-tested without torch."""
from __future__ import annotations

import json
import shutil
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"


def _merge_missing(local: dict, defaults: dict) -> int:
    """Add keys of `defaults` that `local` lacks (recursively); user values always win."""
    added = 0
    for key, value in defaults.items():
        if key not in local:
            local[key] = json.loads(json.dumps(value))
            added += 1
        elif isinstance(local[key], dict) and isinstance(value, dict):
            added += _merge_missing(local[key], value)
    return added


def ensure_local_config() -> None:
    """config/settings.json and rewards.json are local copies of the tracked *.default.json files (self-healing)."""
    for name in ("settings", "rewards"):
        default = CONFIG_DIR / f"{name}.default.json"
        local = CONFIG_DIR / f"{name}.json"
        if not default.is_file():
            continue
        defaults = json.loads(default.read_text(encoding="utf-8"))
        try:
            current = json.loads(local.read_text(encoding="utf-8"))
            if not isinstance(current, dict):
                raise ValueError
        except (OSError, ValueError):
            current = None
        if current is None:
            if local.exists():  # never destroy a hand-edited (but broken) file: keep a copy next to it
                shutil.copyfile(local, local.with_name(f"{local.name}.unreadable-{int(time.time() * 1000)}"))
            data = defaults
        elif _merge_missing(current, defaults):
            data = current
        else:
            continue
        tmp = local.with_name(f".{local.name}.tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        tmp.replace(local)


def load_json(name: str) -> dict:
    ensure_local_config()
    with open(CONFIG_DIR / name, "r", encoding="utf-8") as fh:
        return json.load(fh)


def load_settings() -> dict:
    return load_json("settings.json")


def bridge_url(settings: dict) -> str:
    b = settings["bridge"]
    return f"ws://{b['host']}:{b['port']}"
