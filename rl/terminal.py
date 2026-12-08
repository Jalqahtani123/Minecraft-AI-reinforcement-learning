"""Interactive terminal for training / play: non-blocking stdin commands + safe Ctrl+C.

    save [tag]   pause | resume   duel | train   watch N   kit <sword|axe|utility>
    team <1-10>  status           help           quit

The same commands arrive from the dashboard buttons and `!bot ...` chat (pushed by Node as
{"type": "command", ...}); the trainer handles all three sources identically.

Ctrl+C: the first press asks for a clean shutdown - the current step finishes, every bot's keys
are released, the active models/<brain>/ folder is saved and the local Paper server
is stopped by the launcher. A second press exits immediately (os._exit(1)).
"""
from __future__ import annotations

import os
import queue
import signal
import sys
import threading

KITS = {"sword": "sword", "axe": "axe", "axe_shield": "axe", "shield": "axe", "utility": "utility", "full": "utility",
        "uhc": "uhc", "diamond": "uhc", "smp": "smp", "mace": "mace", "wind": "mace", "potpvp": "potpvp", "pot": "potpvp"}
ALIASES = {"exit": "quit", "q": "quit", "stop": "quit", "deterministic": "duel", "eval": "duel", "stochastic": "train", "?": "help"}
COMMANDS = ("save", "pause", "resume", "duel", "train", "watch", "kit", "team", "status", "help", "quit")
HELP = (
    "commands: save [tag] | pause | resume | duel (deterministic) | train (stochastic) | watch N "
    "| kit <sword|axe|utility|uhc|smp|mace|potpvp> | team <1-10> | status | help | quit   (Ctrl+C = save & quit, twice = force)"
)


class CommandError(ValueError):
    pass


def parse_command(line: str):
    """'kit Axe' -> ('kit', 'axe'). Returns None for blank lines; raises CommandError otherwise."""
    parts = str(line).strip().split()
    if not parts:
        return None
    cmd = ALIASES.get(parts[0].lower(), parts[0].lower())
    arg = parts[1] if len(parts) > 1 else None
    if cmd not in COMMANDS:
        raise CommandError(f"unknown command '{parts[0]}'. {HELP}")
    if cmd == "watch":
        if arg is None or not arg.isdigit() or int(arg) < 1:
            raise CommandError("usage: watch N (arena number, 1..arenas)")
        return cmd, int(arg)
    if cmd == "team":
        if arg is None or not arg.isdigit() or not 1 <= int(arg) <= 10:
            raise CommandError("usage: team <1-10> (bots per team: 1 = 1v1, 2 = 2v2 ...)")
        return cmd, int(arg)
    if cmd == "kit":
        key = (arg or "").lower()
        if key not in KITS:
            raise CommandError("usage: kit <sword|axe|utility>")
        return cmd, KITS[key]
    if cmd == "save":
        return cmd, arg
    return cmd, None


def normalize_event(ev: dict):
    """A pushed {'type':'command', cmd, arg} from Node -> (cmd, arg) or None if invalid."""
    cmd = ev.get("cmd")
    arg = ev.get("arg")
    try:
        return parse_command(f"{cmd} {'' if arg is None else arg}")
    except CommandError:
        return None


class Terminal:
    def __init__(self, read_stdin: bool = True, install_sigint: bool = True, out=None, saves: bool = True):
        self.queue: queue.Queue = queue.Queue()
        self.interrupts = 0
        self.stop_requested = threading.Event()
        self.out = out or sys.stdout
        self._read_stdin = read_stdin and sys.stdin is not None and sys.stdin.isatty()
        self._install = install_sigint
        self._prev_handler = None
        self._prev_term = None
        self.saves = saves  # False in play mode: nothing is ever written

    def start(self) -> "Terminal":
        if self._install and threading.current_thread() is threading.main_thread():
            self._prev_handler = signal.signal(signal.SIGINT, self._on_sigint)
            if hasattr(signal, "SIGTERM"):  # `kill`, closing the terminal and the launcher's shutdown save exactly like Ctrl+C
                self._prev_term = signal.signal(signal.SIGTERM, self._on_sigterm)
        if self._read_stdin:
            threading.Thread(target=self._reader, name="terminal-stdin", daemon=True).start()
        return self

    def close(self) -> None:
        if self._prev_handler is not None:
            try:
                signal.signal(signal.SIGINT, self._prev_handler)
            except (ValueError, TypeError):
                pass
            self._prev_handler = None
        if self._prev_term is not None:
            try:
                signal.signal(signal.SIGTERM, self._prev_term)
            except (ValueError, TypeError):
                pass
            self._prev_term = None

    def _print(self, text: str) -> None:
        try:
            self.out.write("\n" + text + "\n")
            self.out.flush()
        except Exception:
            pass

    def _on_sigterm(self, signum=None, frame=None) -> None:
        if not self.stop_requested.is_set():
            self._print("[stop signal] finishing this step, then saving the active brain and exiting...")
            self.stop_requested.set()
            self.queue.put(("quit", None, "signal"))

    def _on_sigint(self, signum=None, frame=None) -> None:
        self.interrupts += 1
        if self.interrupts == 1:
            what = "saving the active brain folder, stopping the server" if self.saves else "disconnecting the bots (nothing is saved)"
            self._print(f"[Ctrl+C] finishing this step, releasing inputs, {what}... (press Ctrl+C again to force quit)")
            self.stop_requested.set()
            self.queue.put(("quit", None, "ctrl+c"))
        else:
            self._print("[Ctrl+C] forced exit.")
            try:
                self.out.flush()
            finally:
                os._exit(1)

    def _reader(self) -> None:
        while True:
            try:
                line = sys.stdin.readline()
            except (EOFError, OSError, ValueError):
                return
            if line == "":  # EOF (stdin closed)
                return
            self.feed(line, "terminal")

    def feed(self, line: str, source: str = "terminal") -> None:
        try:
            parsed = parse_command(line)
        except CommandError as exc:
            self._print(str(exc))
            return
        if parsed is None:
            return
        if parsed[0] == "help":
            self._print(HELP)
            return
        if parsed[0] == "quit":
            self.stop_requested.set()
        self.queue.put((*parsed, source))

    def poll(self, bridge=None):
        """Every pending command as (cmd, arg, source), terminal and dashboard/chat alike.

        Other pushed bridge events (mode / skill / resize) are returned separately."""
        cmds, other = [], []
        if bridge is not None:
            for ev in bridge.drain_events():
                if ev.get("type") == "command":
                    parsed = normalize_event(ev)
                    if parsed is not None and parsed[0] != "help":
                        if parsed[0] == "quit":
                            self.stop_requested.set()
                        cmds.append((*parsed, ev.get("source", "dashboard")))
                else:
                    other.append(ev)
        while True:
            try:
                cmds.append(self.queue.get_nowait())
            except queue.Empty:
                break
        return cmds, other
