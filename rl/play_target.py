"""Where DriftAI plays: a Singleplayer LAN world or a Multiplayer server. Dependency-free (unit-tested)."""
from __future__ import annotations

from dataclasses import dataclass


class TargetError(ValueError):
    pass


@dataclass(frozen=True)
class PlayTarget:
    host: str
    port: int
    microsoft: bool = False

    def node_args(self) -> list[str]:
        args = ["--mode", "play", "--external", "--host", self.host, "--port", str(self.port)]
        if self.microsoft:
            args.append("--microsoft")
        return args

    def label(self) -> str:
        return f"{self.host}:{self.port}" + (" (Microsoft login)" if self.microsoft else "")


def parse_port(text: str) -> int:
    text = str(text).strip()
    if not text.isdigit() or not 1 <= int(text) <= 65535:
        raise TargetError(f"'{text}' is not a valid port (1-65535)")
    return int(text)


def parse_host_port(text: str, default_port: int = 25565) -> tuple[str, int]:
    """`host`, `host:port` or `[ipv6]:port` -> (host, port)."""
    text = text.strip()
    if not text:
        raise TargetError("enter a server address like play.example.com:25565")
    if text.startswith("["):
        host, sep, rest = text[1:].partition("]")
        if not host:
            raise TargetError(f"bad address '{text}'")
        port = parse_port(rest[1:]) if rest.startswith(":") else default_port
        return host, port
    if text.count(":") == 1:
        host, port_text = text.split(":")
        if not host:
            raise TargetError(f"bad address '{text}'")
        return host, parse_port(port_text)
    if ":" in text:
        raise TargetError("wrap IPv6 addresses in [brackets], e.g. [::1]:25565")
    return text, default_port


def lan_target(port_text: str) -> PlayTarget:
    """Singleplayer world opened to LAN: always this machine, offline accounts."""
    return PlayTarget("127.0.0.1", parse_port(port_text), False)


def server_target(address: str, microsoft: bool = False) -> PlayTarget:
    host, port = parse_host_port(address)
    return PlayTarget(host, port, microsoft)


def _ask(prompt: str, input_fn) -> str:
    return input_fn(prompt).strip()


def choose_target(input_fn=input, print_fn=print) -> PlayTarget:
    """Interactive launcher menu."""
    print_fn("Where should DriftAI play?")
    print_fn("  [1] Singleplayer World (Open to LAN)")
    print_fn("  [2] Multiplayer Server")
    while True:
        choice = _ask("Choose 1 or 2: ", input_fn)
        if choice in ("1", "2"):
            break
        print_fn("Please type 1 or 2.")
    if choice == "1":
        print_fn("In your world: Esc > Open to LAN > Start LAN World, then read the port from the chat message.")
        while True:
            try:
                return lan_target(_ask("LAN port (e.g. 55916): ", input_fn))
            except TargetError as exc:
                print_fn(exc)
    while True:
        try:
            address = _ask("Server host:port (e.g. play.example.com:25565): ", input_fn)
            host, port = parse_host_port(address)
            break
        except TargetError as exc:
            print_fn(exc)
    answer = _ask("Online-mode server? Log in with your Microsoft account (--microsoft)? [y/N]: ", input_fn).lower()
    return PlayTarget(host, port, answer in ("y", "yes", "--microsoft"))
