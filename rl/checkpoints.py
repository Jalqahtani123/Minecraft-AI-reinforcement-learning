"""Checkpoint store with a hard cap: at most `max_checkpoints` (2) zips and `max_total_mb` (10 MB).

`models/latest.zip` is overwritten by autosaves and by the clean Ctrl+C / `quit` shutdown.
`save <tag>` writes `models/driftai_<tag>.zip`; the oldest extra file is deleted whenever the cap
would be exceeded (latest.zip is never pruned). `models/meta.json` (stage + Elo) is a few bytes.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

LATEST = "latest.zip"
_TAG = re.compile(r"[^A-Za-z0-9_-]+")


def clean_tag(tag: str) -> str:
    tag = _TAG.sub("-", str(tag)).strip("-")[:40]
    return tag or "manual"


class RollingCheckpoints:
    def __init__(self, directory, prefix="driftai", max_checkpoints=2, max_total_mb=10.0):
        self.dir = Path(directory)
        self.prefix = prefix
        self.max_checkpoints = max(1, int(max_checkpoints))
        self.max_total_bytes = int(float(max_total_mb) * 1024 * 1024)

    @property
    def meta_path(self) -> Path:
        return self.dir / "meta.json"

    @property
    def latest_path(self) -> Path:
        return self.dir / LATEST

    def list(self):
        """Checkpoint zips (latest.zip + driftai_*.zip), oldest -> newest by modification time."""
        if not self.dir.is_dir():
            return []
        items = [p for p in self.dir.iterdir() if p.name == LATEST or (p.name.startswith(f"{self.prefix}_") and p.suffix == ".zip")]
        return sorted(items, key=lambda p: (p.stat().st_mtime, p.name))

    def latest(self):
        if self.latest_path.exists():
            return self.latest_path
        items = self.list()
        return items[-1] if items else None

    def total_bytes(self) -> int:
        total = sum(p.stat().st_size for p in self.list())
        if self.meta_path.exists():
            total += self.meta_path.stat().st_size
        return total

    def _write(self, model, path: Path) -> Path:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.stem + ".tmp.zip")
        model.save(str(tmp))
        tmp.replace(path)  # atomic: a crash never leaves a half-written checkpoint
        self.prune()
        return path

    def save_latest(self, model) -> Path:
        return self._write(model, self.latest_path)

    def save_tagged(self, model, tag: str) -> Path:
        return self._write(model, self.dir / f"{self.prefix}_{clean_tag(tag)}.zip")

    def prune(self) -> None:
        extras = [p for p in self.list() if p.name != LATEST]
        while extras and len(extras) + (1 if self.latest_path.exists() else 0) > self.max_checkpoints:
            extras.pop(0).unlink()
        while extras and self.total_bytes() > self.max_total_bytes:
            extras.pop(0).unlink()
        if self.total_bytes() > self.max_total_bytes:
            print("WARNING: latest.zip alone exceeds the disk cap (storage.max_total_mb)")

    # Curriculum stage + Elo (a few dozen bytes). Written by training only, read by play.
    def read_meta(self) -> dict:
        try:
            return json.loads(self.meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def write_meta(self, meta: dict) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        self.meta_path.write_text(json.dumps(meta), encoding="utf-8")
