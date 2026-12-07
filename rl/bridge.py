"""WebSocket client for the Node.js mineflayer server (ws://127.0.0.1:8765).

One connection carries everything: hello, one batched `step_all` per 50 ms tick, control
messages, and events pushed by Node (in-game `!bot` chat and dashboard button commands).
"""
from __future__ import annotations

import json
import queue
import threading
import time

from websockets.sync.client import connect

# Replies to Python's own requests. EVERY other message from Node is a pushed event (mode, skill, resize, command, brain,
# settings, device, ...): routing by this closed set means a new event type can never be mistaken for a reply and desync the
# strict request/reply stream (that used to crash training when a brain, tuning or hardware change was made on the dashboard).
RESPONSES = {"ack", "reset_all_result", "step_all_result", "ok", "error", "closed"}


class BridgeError(RuntimeError):
    pass


class Bridge:
    def __init__(self, url: str):
        self.url = url
        self._ws = None
        self._responses: queue.Queue = queue.Queue()
        self._events: queue.Queue = queue.Queue()
        self._closed = threading.Event()

    def connect(self, retry_s: float = 2.0, max_wait_s: float = 600.0) -> None:
        deadline = time.time() + max_wait_s
        announced = False
        while True:
            try:
                self._ws = connect(self.url, max_size=None, open_timeout=5)
                break
            except OSError:
                if time.time() > deadline:
                    raise BridgeError(f"could not reach the bot server at {self.url}")
                if not announced:
                    print(f"Waiting for the bot server at {self.url} (start scripts/train first)...")
                    announced = True
                time.sleep(retry_s)
        self._closed.clear()
        self._responses = queue.Queue()
        self._events = queue.Queue()
        threading.Thread(target=self._reader, args=(self._ws,), daemon=True).start()

    def _reader(self, ws) -> None:
        try:
            for raw in ws:
                msg = json.loads(raw)
                self.route(msg)
        except Exception:
            pass
        finally:
            self._closed.set()
            self._responses.put({"type": "closed"})

    def route(self, msg: dict) -> None:
        """A reply goes to the waiting request, anything else is a pushed event."""
        (self._responses if msg.get("type") in RESPONSES else self._events).put(msg)

    def send(self, msg: dict) -> None:
        if self._closed.is_set() or self._ws is None:
            raise BridgeError("bridge is closed")
        try:
            self._ws.send(json.dumps(msg))
        except Exception as exc:
            raise BridgeError(f"send failed: {exc}")

    def recv(self, timeout: float = 60.0) -> dict:
        try:
            resp = self._responses.get(timeout=timeout)
        except queue.Empty:
            raise BridgeError(f"no reply from the bot server within {timeout:.0f}s")
        if resp.get("type") == "closed":
            self._responses.put(resp)  # keep poisoned for later callers
            raise BridgeError("bridge closed by the bot server")
        if resp.get("type") == "error":
            raise BridgeError(resp.get("message", "unknown bot server error"))
        return resp

    def request(self, msg: dict, timeout: float = 60.0) -> dict:
        self.send(msg)
        return self.recv(timeout)

    def notify(self, msg: dict) -> None:
        """Fire-and-forget (HUD updates)."""
        try:
            self.send(msg)
        except BridgeError:
            pass

    def drain_events(self) -> list:
        """Pushed events: `!bot` chat (mode / skill / resize) and dashboard/chat commands, oldest first."""
        out = []
        while True:
            try:
                out.append(self._events.get_nowait())
            except queue.Empty:
                return out

    @property
    def is_closed(self) -> bool:
        return self._ws is None or self._closed.is_set()

    def close(self) -> None:
        try:
            if self._ws is not None:
                self._ws.close()
        except Exception:
            pass
        self._ws = None
