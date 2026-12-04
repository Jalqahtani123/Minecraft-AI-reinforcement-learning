"""WebSocket client for the Node.js mineflayer server (ws://127.0.0.1:8765)."""
from __future__ import annotations

import json
import queue
import threading
import time

from websockets.sync.client import connect


class BridgeError(RuntimeError):
    pass


class Bridge:
    def __init__(self, url: str):
        self.url = url
        self._ws = None
        self._responses: queue.Queue = queue.Queue()
        self._modes: queue.Queue = queue.Queue()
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
                    print(f"Waiting for the bot server at {self.url} (start scripts/train_20x first)...")
                    announced = True
                time.sleep(retry_s)
        self._closed.clear()
        self._responses = queue.Queue()
        self._modes = queue.Queue()
        threading.Thread(target=self._reader, args=(self._ws,), daemon=True).start()

    def _reader(self, ws) -> None:
        try:
            for raw in ws:
                msg = json.loads(raw)
                (self._modes if msg.get("type") == "mode" else self._responses).put(msg)
        except Exception:
            pass
        finally:
            self._closed.set()
            self._responses.put({"type": "closed"})

    def request(self, msg: dict, timeout: float = 60.0) -> dict:
        if self._closed.is_set() or self._ws is None:
            raise BridgeError("bridge is closed")
        try:
            self._ws.send(json.dumps(msg))
        except Exception as exc:
            raise BridgeError(f"send failed: {exc}")
        try:
            resp = self._responses.get(timeout=timeout)
        except queue.Empty:
            raise BridgeError(f"no reply to '{msg.get('type')}' within {timeout:.0f}s")
        if resp.get("type") == "closed":
            raise BridgeError("bridge closed by the bot server")
        if resp.get("type") == "error":
            raise BridgeError(resp.get("message", "unknown bot server error"))
        return resp

    def poll_mode(self):
        """Latest mode change pushed by an in-game `!bot` command, or None."""
        latest = None
        while True:
            try:
                latest = self._modes.get_nowait()
            except queue.Empty:
                return latest

    def close(self) -> None:
        try:
            if self._ws is not None:
                self._ws.close()
        except Exception:
            pass
        self._ws = None
