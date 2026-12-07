"""Where PvpBot plays: a Singleplayer LAN world or a Multiplayer server. Dependency-free (unit-tested)."""
from __future__ import annotations

from dataclasses import dataclass


class TargetError(ValueError):
    pass


def _ask(prompt: str, input_fn) -> str:
    return input_fn(prompt).strip()


@dataclass(frozen=True)
class PlayTarget:
    host: str
    port: int
    microsoft: bool = False
    bots: int = 1

    def node_args(self) -> list[str]:
        args = ["--mode", "play", "--external", "--host", self.host, "--port", str(self.port), "--bots", str(self.bots)]
        if self.microsoft:
            args.append("--microsoft")
        return args

    def label(self) -> str:
        return f"{self.host}:{self.port}" + (" (Microsoft login)" if self.microsoft else "")


MAX_TEAM = 10
TEAM_MENU = {"1": 1, "2": 2, "3": 3}


def parse_team_size(text) -> int:
    text = str(text).strip().lower()
    if "v" in text:  # "4v4"
        left, _, right = text.partition("v")
        if left != right:
            raise TargetError("use an even match like 4v4")
        text = left
    if not text.isdigit() or not 1 <= int(text) <= MAX_TEAM:
        raise TargetError(f"team size must be 1-{MAX_TEAM}")
    return int(text)


def choose_team_size(input_fn=input, print_fn=print) -> int:
    """How many PvpBot bots join: 1v1 / 2v2 / 3v3 / custom NvN. Humans fill the other side
    (or join the bots' side: allies are read from the server's scoreboard teams)."""
    print_fn("Match format (MC-RL-bot bots on one team, humans on the server fight them or alongside them):")
    print_fn("  [1] 1v1   (1 MC-RL-bot bot)")
    print_fn("  [2] 2v2   (2 MC-RL-bot bots)")
    print_fn("  [3] 3v3   (3 MC-RL-bot bots)")
    print_fn("  [4] Custom NvN")
    while True:
        choice = _ask("Choose 1-4 [1]: ", input_fn) or "1"
        if choice in TEAM_MENU:
            return TEAM_MENU[choice]
        if choice == "4":
            while True:
                try:
                    return parse_team_size(_ask(f"Bots per team N (1-{MAX_TEAM}): ", input_fn))
                except TargetError as exc:
                    print_fn(exc)
        print_fn("Please type 1, 2, 3 or 4.")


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


def lan_target(port_text: str, microsoft: bool = False) -> PlayTarget:
    """Singleplayer world opened to LAN: always this machine. Vanilla LAN worlds verify accounts (online mode),
    so the bot needs --microsoft there unless a mod / the bundled offline server is used."""
    return PlayTarget("127.0.0.1", parse_port(port_text), microsoft)


def server_target(address: str, microsoft: bool = False) -> PlayTarget:
    host, port = parse_host_port(address)
    return PlayTarget(host, port, microsoft)


def choose_target(input_fn=input, print_fn=print) -> PlayTarget:
    """Interactive launcher menu."""
    print_fn("Where should MC-RL-bot play?")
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
                port = parse_port(_ask("LAN port (e.g. 55916): ", input_fn))
                break
            except TargetError as exc:
                print_fn(exc)
        print_fn("Vanilla Open-to-LAN worlds check Minecraft accounts: the bot needs its own Microsoft account (1 bot).")
        answer = _ask("Log the bot in with a Microsoft account (--microsoft)? [y/N]: ", input_fn).lower()
        return PlayTarget("127.0.0.1", port, answer in ("y", "yes", "--microsoft"))
    while True:
        try:
            address = _ask("Server host:port (e.g. play.example.com:25565): ", input_fn)
            host, port = parse_host_port(address)
            break
        except TargetError as exc:
            print_fn(exc)
    answer = _ask("Online-mode server? Log in with your Microsoft account (--microsoft)? [y/N]: ", input_fn).lower()
    return PlayTarget(host, port, answer in ("y", "yes", "--microsoft"))
