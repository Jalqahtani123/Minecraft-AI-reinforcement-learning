"""Find the LAN port of the player's own Minecraft world so Screen Control needs no host / port and no PaperMC.

Minecraft logs `Started serving on <port>` (1.20+) or `Local game hosted on port <port>` when a world is opened
to LAN; the newest such line in logs/latest.log (next to options.txt) is the world to watch.
"""
from __future__ import annotations

import re
from pathlib import Path

_PORT = re.compile(r"(?:Started serving on|Local game hosted on port)\s+(\d{2,5})")
_CLOSED = re.compile(r"Stopping server|Stopped serving|Saving and pausing game")


def lan_port_from_log(text: str) -> int | None:
    """Newest LAN port announced in a latest.log text, or None (also None when the world was closed afterwards)."""
    port = None
    for line in text.splitlines():
        m = _PORT.search(line)
        if m and 1 <= int(m.group(1)) <= 65535:
            port = int(m.group(1))
        elif port is not None and _CLOSED.search(line) and "Started serving" not in line:
            port = None
    return port


def detect_lan(options_path) -> dict | None:
    """{'host': '127.0.0.1', 'port': N} from the instance's logs/latest.log, or None."""
    if not options_path:
        return None
    log = Path(options_path).parent / "logs" / "latest.log"
    try:
        port = lan_port_from_log(log.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None
    return {"host": "127.0.0.1", "port": port} if port else None
