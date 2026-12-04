"""Rolling checkpoint store with a hard cap on count and total disk usage."""
from __future__ import annotations

import json
import re
from pathlib import Path

_PATTERN = re.compile(r"^(?P<prefix>.+)_step_(?P<step>\d+)\.zip$")


class RollingCheckpoints:
    def __init__(self, directory, prefix="driftai", max_checkpoints=3, max_total_mb=15.0):
        self.dir = Path(directory)
        self.prefix = prefix
        self.max_checkpoints = max(1, int(max_checkpoints))
        self.max_total_bytes = int(float(max_total_mb) * 1024 * 1024)

    @property
    def meta_path(self) -> Path:
        return self.dir / "meta.json"

    def list(self):
        """[(step, path)] sorted oldest -> newest."""
        if not self.dir.is_dir():
            return []
        items = []
        for p in self.dir.iterdir():
            m = _PATTERN.match(p.name)
            if m and m.group("prefix") == self.prefix:
                items.append((int(m.group("step")), p))
        return sorted(items)

    def latest(self):
        items = self.list()
        return items[-1][1] if items else None

    def total_bytes(self) -> int:
        """Checkpoint zips plus the tiny meta.json."""
        total = sum(p.stat().st_size for _, p in self.list())
        if self.meta_path.exists():
            total += self.meta_path.stat().st_size
        return total

    def save(self, model, step: int) -> Path:
        self.dir.mkdir(parents=True, exist_ok=True)
        path = self.dir / f"{self.prefix}_step_{int(step):012d}.zip"
        model.save(str(path))
        self.prune()
        return path

    def prune(self) -> None:
        items = self.list()
        while len(items) > self.max_checkpoints:
            items.pop(0)[1].unlink()
        while len(items) > 1 and self.total_bytes() > self.max_total_bytes:
            items.pop(0)[1].unlink()
        if self.total_bytes() > self.max_total_bytes:
            print("WARNING: newest checkpoint alone exceeds the disk cap (max_total_mb)")

    # Curriculum stage + Elo (a few dozen bytes). Written by training only, read by play.
    def read_meta(self) -> dict:
        try:
            return json.loads(self.meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def write_meta(self, meta: dict) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        self.meta_path.write_text(json.dumps(meta), encoding="utf-8")
