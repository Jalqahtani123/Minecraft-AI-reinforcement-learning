"""LAN address of this laptop, for the phone dashboard link. No packets are sent."""
from __future__ import annotations

import socket


def lan_ip() -> str | None:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # UDP connect only picks a route; nothing is transmitted
        ip = s.getsockname()[0]
        return None if ip.startswith("127.") else ip
    except OSError:
        return None
    finally:
        s.close()


def dashboard_banner(settings: dict) -> str:
    port = settings["viewer"]["port"]
    ip = lan_ip()
    line = f"Dashboard: http://localhost:{port}"
    if ip and settings["viewer"].get("host", "0.0.0.0") != "127.0.0.1":
        line += f"  |  iPhone/phone on the same Wi-Fi: http://{ip}:{port}"
    return line
