"""Config loading. Dependency-free so it can be unit-tested without torch."""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"


def load_json(name: str) -> dict:
    with open(CONFIG_DIR / name, "r", encoding="utf-8") as fh:
        return json.load(fh)


def load_settings() -> dict:
    return load_json("settings.json")


def bridge_url(settings: dict) -> str:
    b = settings["bridge"]
    return f"ws://{b['host']}:{b['port']}"
