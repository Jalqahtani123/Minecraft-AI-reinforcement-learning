"""Control My Screen: turn DriftAI's actions into real keyboard / mouse input for YOUR Minecraft window.

Safety first:
  * F8 is the emergency stop: every key and mouse button is released at once and control ends.
  * Input is only sent while the focused window's title contains "Minecraft"; alt-tab away and all
    keys are released until you click back in.
  * A countdown (5 s) gives you time to click into the game before anything is pressed.
  * Only movement, jump, sprint, attack, the shield (right mouse) and the sword / axe hotbar keys are
    used - no utility items, no chat, no menus.

Windows only (SendInput / GetAsyncKeyState through ctypes, no extra packages). The pure logic
(ScreenController) is unit-tested with a fake backend on any OS.
"""
from __future__ import annotations

import os
import sys
import time

# Index of fields in the observation vector (bot/obs.js OBS_FIELDS; checked by tests/test_screen.py).
OBS_INDEX = {"cooldown": 12, "busy": 38}

# Scan codes (set 1) for the default Minecraft key bindings. Hardware scan codes work with GLFW.
SCAN = {"forward": 0x11, "left": 0x1E, "back": 0x1F, "right": 0x20, "jump": 0x39, "sprint": 0x1D,
        "slot1": 0x02, "slot2": 0x03}
VK_F8 = 0x77
CLICK_GAP_S = 0.1  # never click faster than 10 CPS
HOLD_KEYS = ("forward", "back", "left", "right", "jump", "sprint")


class ScreenError(RuntimeError):
    pass


def counts_per_degree(sensitivity: float) -> float:
    """Mouse counts per degree of camera turn: vanilla turns f^3 * 1.2 degrees per count, f = s*0.6+0.2."""
    f = sensitivity * 0.6 + 0.2
    return 1.0 / (f * f * f * 1.2)


class ScreenController:
    """Policy action -> key / mouse transitions on a backend. Pure logic, no OS calls of its own."""

    def __init__(self, settings: dict, backend, clock=time.monotonic, countdown_s: float | None = None):
        env, sc, aim = settings["env"], settings.get("screen", {}), settings.get("aim", {})
        self.backend = backend
        self.clock = clock
        self.yaw_bins = env["yaw_bins_deg"]
        self.pitch_bins = env["pitch_bins_deg"]
        self.cpd = counts_per_degree(float(sc.get("mc_sensitivity", aim.get("sensitivity", 0.5))))
        self.accel = float(aim.get("acceleration", 0.55))
        self.max_yaw = float(aim.get("max_yaw_snap_deg", 35))
        self.max_pitch = float(aim.get("max_pitch_snap_deg", 25))
        self.window_word = str(sc.get("window_title", "Minecraft")).lower()
        self.countdown_s = float(sc.get("countdown_s", 5) if countdown_s is None else countdown_s)
        self.cooldown_s = settings["combat"]["sword_cooldown_ticks"] * 0.05
        self.armed_at = self.clock() + self.countdown_s
        self.held: set[str] = set()
        self.right_down = False
        self.v_yaw = self.v_pitch = 0.0
        self.rest_x = self.rest_y = 0.0
        self.last_click = -1e9
        self.focused = False
        self.stopped = False

    def arm(self) -> None:
        """(Re)start the countdown - called once the helper bot has joined and control is about to begin."""
        self.armed_at = self.clock() + self.countdown_s

    # ---- status -----------------------------------------------------------------------------------
    def countdown_left(self) -> float:
        return max(0.0, self.armed_at - self.clock())

    def status(self) -> str:
        if self.stopped:
            return "stopped (F8)"
        if self.countdown_left() > 0:
            return f"starting in {self.countdown_left():.0f}s - click into Minecraft"
        return "in control" if self.focused else "paused: Minecraft window not focused"

    def stop_requested(self) -> bool:
        if self.backend.f8_pressed():
            self.stopped = True
            self.release()
        return self.stopped

    def patch_obs(self, row) -> None:
        """Fill in what only this side knows: the attack cooldown since our last click."""
        since = self.clock() - self.last_click
        row[OBS_INDEX["cooldown"]] = min(1.0, max(0.0, since / self.cooldown_s))
        row[OBS_INDEX["busy"]] = 0.0

    # ---- input ------------------------------------------------------------------------------------
    def release(self) -> None:
        for k in list(self.held):
            self.backend.key(SCAN[k], False)
        self.held.clear()
        if self.right_down:
            self.backend.button("right", False)
            self.right_down = False
        self.v_yaw = self.v_pitch = 0.0

    def _set_keys(self, want: set[str]) -> None:
        for k in sorted(self.held - want):
            self.backend.key(SCAN[k], False)
        for k in sorted(want - self.held):
            self.backend.key(SCAN[k], True)
        self.held = set(want)

    def keys(self) -> dict:
        """Virtual keystroke indicators for the dashboard (W A S D SPRINT JUMP LMB RMB)."""
        h = self.held
        return {"w": "forward" in h, "a": "left" in h, "s": "back" in h, "d": "right" in h,
                "sprint": "sprint" in h, "jump": "jump" in h,
                "lmb": self.clock() - self.last_click < 0.15, "rmb": bool(self.right_down)}

    def apply(self, action) -> None:
        """One policy action (MultiDiscrete list) -> input. None (no target / paused) releases everything."""
        if self.stopped or self.countdown_left() > 0:
            return
        self.focused = self.window_word in self.backend.foreground_title().lower()
        if action is None or not self.focused:
            self.release()
            return
        a = [int(x) for x in action]
        want = set()
        if a[0] == 1:
            want.add("forward")
        elif a[0] == 2:
            want.add("back")
        if a[1] == 1:
            want.add("left")
        elif a[1] == 2:
            want.add("right")
        if a[2] == 1:
            want.add("jump")
        if a[3] == 1 and a[0] == 1:
            want.add("sprint")  # sprint only while moving forward, like a keyboard
        self._set_keys(want)

        # Humanised mouse: ease toward the requested turn, clamp snaps, carry sub-count remainders.
        self.v_yaw += self.accel * (self.yaw_bins[a[5]] - self.v_yaw)
        self.v_pitch += self.accel * (self.pitch_bins[a[6]] - self.v_pitch)
        self.v_yaw = max(-self.max_yaw, min(self.max_yaw, self.v_yaw))
        self.v_pitch = max(-self.max_pitch, min(self.max_pitch, self.v_pitch))
        # mineflayer convention: +yaw turns left, +pitch looks up -> mouse left / up (negative dx / dy)
        fx = -self.v_yaw * self.cpd + self.rest_x
        fy = -self.v_pitch * self.cpd + self.rest_y
        dx, dy = int(round(fx)), int(round(fy))
        self.rest_x, self.rest_y = fx - dx, fy - dy
        if dx or dy:
            self.backend.move(dx, dy)

        if a[8] in (1, 2):
            slot = "slot1" if a[8] == 1 else "slot2"  # kit layout: sword in slot 1, axe in slot 2
            self.backend.key(SCAN[slot], True)
            self.backend.key(SCAN[slot], False)
        block = a[7] == 1 and a[4] != 1
        if block != self.right_down:
            self.backend.button("right", block)
            self.right_down = block
        now = self.clock()
        if a[4] == 1 and now - self.last_click >= CLICK_GAP_S:
            self.backend.button("left", True)
            self.backend.button("left", False)
            self.last_click = now


class WindowsInput:
    """SendInput / GetAsyncKeyState / GetForegroundWindow through ctypes (no extra packages)."""

    def __init__(self):
        import ctypes
        from ctypes import wintypes

        self.ct = ctypes
        ulong_ptr = ctypes.c_size_t

        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                        ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ulong_ptr)]

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                        ("time", wintypes.DWORD), ("dwExtraInfo", ulong_ptr)]

        class HARDWAREINPUT(ctypes.Structure):
            _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]

        class _U(ctypes.Union):
            _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]

        class INPUT(ctypes.Structure):
            _anonymous_ = ("u",)
            _fields_ = [("type", wintypes.DWORD), ("u", _U)]

        self.MOUSEINPUT, self.KEYBDINPUT, self.INPUT = MOUSEINPUT, KEYBDINPUT, INPUT
        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        self.user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
        self.user32.GetAsyncKeyState.argtypes = (ctypes.c_int,)
        self.user32.GetAsyncKeyState.restype = ctypes.c_short
        self.user32.GetForegroundWindow.restype = wintypes.HWND
        self.user32.GetWindowTextW.argtypes = (wintypes.HWND, wintypes.LPWSTR, ctypes.c_int)
        self.user32.GetAsyncKeyState(VK_F8)  # clear the "pressed since last call" bit

    def _send(self, inp) -> None:
        self.user32.SendInput(1, self.ct.byref(inp), self.ct.sizeof(inp))

    def key(self, scan: int, down: bool) -> None:
        flags = 0x0008 | (0 if down else 0x0002)  # KEYEVENTF_SCANCODE | KEYEVENTF_KEYUP
        self._send(self.INPUT(type=1, ki=self.KEYBDINPUT(0, scan, flags, 0, 0)))

    def move(self, dx: int, dy: int) -> None:
        self._send(self.INPUT(type=0, mi=self.MOUSEINPUT(dx, dy, 0, 0x0001, 0, 0)))  # MOUSEEVENTF_MOVE (relative)

    def button(self, which: str, down: bool) -> None:
        flags = {("left", True): 0x0002, ("left", False): 0x0004, ("right", True): 0x0008, ("right", False): 0x0010}
        self._send(self.INPUT(type=0, mi=self.MOUSEINPUT(0, 0, 0, flags[(which, down)], 0, 0)))

    def f8_pressed(self) -> bool:
        return bool(self.user32.GetAsyncKeyState(VK_F8) & 0x8001)

    def foreground_title(self) -> str:
        hwnd = self.user32.GetForegroundWindow()
        if not hwnd:
            return ""
        buf = self.ct.create_unicode_buffer(256)
        self.user32.GetWindowTextW(hwnd, buf, 256)
        return buf.value


def make_screen_controller(settings: dict) -> ScreenController:
    if os.name != "nt" and not os.environ.get("DRIFTAI_FAKE_SCREEN"):
        raise ScreenError(f"Screen control works on Windows only (this is {sys.platform}). "
                          "Use Fight Bot instead.")
    if os.name != "nt":
        backend = _NullInput()  # DRIFTAI_FAKE_SCREEN=1: dry run for testing on Linux / macOS
    else:
        backend = WindowsInput()
    return ScreenController(settings, backend)


class _NullInput:
    def key(self, scan, down):
        pass

    def move(self, dx, dy):
        pass

    def button(self, which, down):
        pass

    def f8_pressed(self):
        return False

    def foreground_title(self):
        return "Minecraft* 1.21.11 (dry run)"
