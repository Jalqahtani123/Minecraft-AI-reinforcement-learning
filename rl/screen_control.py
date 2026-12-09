"""Screen Control: turn MC-RL-bot's actions into real keyboard / mouse input for YOUR Minecraft window.
The opponent is found on screen by rl/screen_vision.py (no server, no observer bot, no PaperMC).

Safety first:
  * F8 (or F9) starts control (once the Minecraft window is focused) and stops it again: every key and mouse button
    is released at once and manual control is yours. Stop in the dashboard does the same.
  * Input is only sent while the focused window's title contains "Minecraft"; alt-tab away and all
    keys are released until you click back in.
  * Your own bindings are read from Minecraft's options.txt (rl/keybinds.py); clean defaults otherwise.
  * Only movement, jump, sprint, attack, right mouse (shield / item use) and the hotbar keys 1-9 are used, in the fixed
    kit layout of bot/kit.js (1 sword, 2 axe, 3 bow, 4 wind charge, 5 pearl, 6 cobweb, 7 golden apple, 8 healing, 9 buff
    potion) - no chat, no menus.
  * The policy steps at 20 Hz; each step's camera turn is split into screen.fps / 20 whole-count mouse slices sent between
    steps (sub-tick interpolation), so the crosshair glides at the capture rate instead of jumping once per tick.
  * Anti-snap: the requested turn is eased (screen.aim_smoothing 0.38 = share of the previous turn kept each tick) and no
    captured frame turns more than screen.max_turn_deg_per_frame (6.5 degrees).
  * Roam / Hunter (screen.auto_search, default on): nobody on screen past the 350 ms lock hysteresis (screen.lock_hysteresis_ms)
    -> rl/screen_track.SearchSweep sweeps the camera +-85 degrees at ~140 degrees/s with a level pitch, holds W + Sprint, jumps
    now and then and turns away from walls it is stuck on; the very frame a target shows up cancels it (on_frame()).

Windows only (SendInput / GetAsyncKeyState through ctypes, no extra packages). The pure logic
(ScreenController) is unit-tested with a fake backend on any OS.
"""
from __future__ import annotations

import math
import os
import random
import sys
import time

# Index of fields in the observation vector (bot/obs.js OBS_FIELDS; checked by tests/test_screen.py).
OBS_INDEX = {"cooldown": 12, "busy": 38}

from rl.keybinds import EXT, build_keymap, load_keybinds

VK_F8 = 0x77
VK_F9 = 0x78  # laptops often bind F8 to Airplane Mode while Fn Lock is off: F9 toggles as well
VK_ESCAPE = 0x1B  # kill switch: Esc stops control and releases every input at once (and opens Minecraft's menu as usual)

# Screen Control profiles (screen.profile). Reaction = the policy's 1-tick observation delay (50 ms) + the extra input delay.
PROFILES = {
    "tournament": {"label": "Tournament Pro (50ms / 1-tick)", "extra_ms": (0, 0), "accel": None, "jitter": 0.0},
    "human": {"label": "Human-Like Pro (65-85ms + GCD mouse curve)", "extra_ms": (15, 35), "accel": 0.55, "jitter": 0.04},
}


def profile_of(settings: dict) -> str:
    p = str((settings.get("screen") or {}).get("profile", "tournament")).lower()
    return p if p in PROFILES else "tournament"
CLICK_GAP_S = 0.1  # never click faster than 10 CPS
MAX_TURN_DEG_PER_FRAME = 6.5  # screen.max_turn_deg_per_frame: anti-snap limit per captured frame (780 degrees/s at 120 FPS)
PREWARM_BUDGET_MS = 150.0  # F8 -> first input: everything heavy (OpenCV kernels, the first inference) is warmed before that


class ScreenError(RuntimeError):
    pass


MOUSEEVENTF_MOVE = 0x0001  # relative motion only (the absolute flag is 0x8000)
KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE = 0x0001, 0x0002, 0x0008
_INT32 = 2 ** 31 - 1
FOCUS_HINT = "Focus Minecraft (unpaused) to begin"
RAW_INPUT_NOTE = "Set Raw Input: OFF in Minecraft > Options > Controls > Mouse Settings so the camera follows SendInput."
TEST_TURN_DEG = 30.0  # the Test Move camera nudge (turned right, then back)
TEST_STEPS = 10  # 10 x 50 ms each way = about 1 second in total
RAW_INPUT_WARNING = "Raw Input is ON in Minecraft (options.txt rawMouseInput:true): set Options > Controls > Mouse Settings > Raw Input: OFF"
UNTRAINED_WARNING = "Brain has 0 training steps — pick Training on the dashboard first so it learns to aim and fight"


def untrained_warning(meta: dict | None) -> str | None:
    """A brain with 0 training steps still has its random starting weights: it cannot aim or fight yet."""
    return UNTRAINED_WARNING if not int((meta or {}).get("total_steps") or 0) else None


def mouse_move_payload(dx: int, dy: int) -> dict:
    """MOUSEINPUT fields for a relative camera move (what Minecraft's raw mouse input reads)."""
    def clamp(v):
        v = float(v)
        return 0 if not math.isfinite(v) else max(-_INT32, min(_INT32, int(v)))  # NaN / inf never reach SendInput
    return {"dx": clamp(dx), "dy": clamp(dy), "mouseData": 0, "dwFlags": MOUSEEVENTF_MOVE, "time": 0, "dwExtraInfo": 0}


def key_payload(scan: int, down: bool) -> dict:
    """KEYBDINPUT fields for a hardware scan-code key event (extended keys carry the E0 flag)."""
    flags = KEYEVENTF_SCANCODE | (0 if down else KEYEVENTF_KEYUP) | (KEYEVENTF_EXTENDEDKEY if scan & EXT else 0)
    return {"wVk": 0, "wScan": scan & 0xFF, "dwFlags": flags, "time": 0, "dwExtraInfo": 0}


def counts_per_degree(sensitivity: float) -> float:
    """Mouse counts per degree of camera turn: vanilla turns f^3 * 1.2 degrees per count, f = s*0.6+0.2."""
    f = sensitivity * 0.6 + 0.2
    return 1.0 / (f * f * f * 1.2)


class ScreenController:
    """Policy action -> key / mouse transitions on a backend. Pure logic, no OS calls of its own."""

    def __init__(self, settings: dict, backend, clock=time.monotonic, countdown_s: float | None = None,
                 keymap: dict | None = None, active: bool = True):
        env, sc, aim = settings["env"], settings.get("screen", {}), settings.get("aim", {})
        self.backend = backend
        self.clock = clock
        self.yaw_bins = env["yaw_bins_deg"]
        self.pitch_bins = env["pitch_bins_deg"]
        self.keymap = keymap or build_keymap()
        self.binds = {a: v["input"] for a, v in self.keymap["actions"].items()}
        auto = sc.get("use_options_txt", True) and self.keymap.get("found")
        self.cpd = counts_per_degree(self.keymap["sensitivity"] if auto else float(sc.get("mc_sensitivity", aim.get("sensitivity", 0.5))))
        # screen.aim_smoothing (0.38): share of the previous tick's turn that is kept, so the turn eases in (anti-snap); without
        # it the arenas' aim.acceleration applies (fallbacks = the Snappy (Best Optimization) aim)
        smooth = sc.get("aim_smoothing")
        try:
            smooth = None if smooth is None else max(0.0, min(0.9, float(smooth)))
        except (TypeError, ValueError):
            smooth = None
        self.aim_smoothing = smooth
        self.accel = (1.0 - smooth) if smooth is not None else float(aim.get("acceleration", 0.8))
        self.base_accel = self.accel
        try:
            self.max_turn_frame = max(0.0, float(sc.get("max_turn_deg_per_frame", MAX_TURN_DEG_PER_FRAME)))
        except (TypeError, ValueError):
            self.max_turn_frame = MAX_TURN_DEG_PER_FRAME
        from rl.screen_track import SearchSweep, search_cfg
        self.auto_search = bool(sc.get("auto_search", True))
        self.search = SearchSweep(**search_cfg(sc))
        self.rng = random.Random()
        self.set_profile(profile_of(settings))
        self.max_yaw = float(aim.get("max_yaw_snap_deg", 50))
        self.max_pitch = float(aim.get("max_pitch_snap_deg", 35))
        self.window_word = str(sc.get("window_title", "Minecraft")).lower()
        self.countdown_s = float(sc.get("countdown_s", 0) if countdown_s is None else countdown_s)
        self.cooldown_s = settings["combat"]["sword_cooldown_ticks"] * 0.05
        self.axe_cooldown_s = float(settings["combat"].get("axe_cooldown_ticks", 22.22)) * 0.05
        from rl.screen_track import SelfState
        from rl.screen_vision import DEFAULT_FPS, normalize_fps
        self.mouse_interp = bool(sc.get("mouse_interp", True))
        self.set_fps(sc.get("fps", DEFAULT_FPS))
        self._slices: list[tuple[int, int]] = []  # the rest of this tick's mouse turn, sent by subtick()
        self.me = SelfState(sc.get("kit") or (settings.get("kit") or {}).get("preset") or "sword")  # shared with the Observer
        self.armed_at = self.clock() + self.countdown_s
        self.held: set[str] = set()
        self.right_down = False
        self.v_yaw = self.v_pitch = 0.0
        self.rest_x = self.rest_y = 0.0
        self.last_click = -1e9
        self.focused = False
        self._fails = 0
        self.reason = None  # why nothing is pressed right now ("no opponent", "paused")
        self.warning = None  # focus / injection problem to show in the terminal and dashboard
        self._announced = None
        self.active = active  # False = standby: nothing is pressed until F8 / the dashboard starts control
        self.turn_deg = self.pitch_deg = 0.0  # camera turn we sent since the last take_turn() (vision removes it from d_yaw)
        self.pitch_total = 0.0  # pitch turned since control started (degrees, + = up): the search eases it back to level
        self.pipeline = None  # rl.screen_vision.Pipeline, set by make_screen_controller (frames come from your own window)
        self.clicks = self.target_clicks = 0  # attacks sent / sent with the crosshair on the target (Creator HUD)
        self.started_at = None  # when control was last started (F8 / F9, dashboard)
        self.startup_ms = None  # start -> first input sent
        self.warm_ms = None  # prewarm() time (OpenCV kernels + the first inference)
        self.cancel_ms = None  # detection -> search cancelled, newest

    def set_fps(self, fps) -> int:
        """screen.fps (30 / 60 / 120 / 144 / 240): capture rate and the number of mouse slices per 50 ms policy tick."""
        from rl.screen_vision import normalize_fps
        self.fps = normalize_fps(fps)
        self.subticks = max(1, int(round(self.fps / 20.0))) if self.mouse_interp else 1
        src = getattr(self.pipeline, "source", None) if getattr(self, "pipeline", None) is not None else None
        if src is not None and hasattr(src, "set_fps"):
            src.set_fps(self.fps)
        return self.fps

    def set_profile(self, name: str) -> str:
        """Tournament Pro: 1-tick reaction, Snappy aim. Human-Like Pro: 15-35 ms more per action (65-85 ms in total), a softer
        mouse acceleration and a small speed-proportional wobble; every movement stays whole mouse counts, so Minecraft's own
        sensitivity grid (GCD) applies to every rotation."""
        self.profile = name if name in PROFILES else "tournament"
        p = PROFILES[self.profile]
        self.accel = min(self.base_accel, p["accel"]) if p["accel"] else self.base_accel
        self.jitter = float(p["jitter"])
        return self.profile

    def input_delay_s(self) -> float:
        lo, hi = PROFILES[self.profile]["extra_ms"]
        return 0.0 if hi <= 0 else self.rng.uniform(lo, hi) / 1000.0

    def reaction_ms(self) -> str:
        lo, hi = PROFILES[self.profile]["extra_ms"]
        return "50" if hi <= 0 else f"{50 + lo}-{50 + hi}"

    def take_turn(self) -> tuple[float, float]:
        """(yaw, pitch) in radians we turned the camera since the last call (+yaw = left, +pitch = up)."""
        out = (math.radians(self.turn_deg), math.radians(self.pitch_deg))
        self.turn_deg = self.pitch_deg = 0.0
        return out

    def arm(self) -> None:
        """Control begins: immediately when Minecraft is already the focused window (F8 / F9, or the dashboard button while the game
        is in front); the countdown (screen.countdown_s) only runs when it is NOT focused, e.g. started from the browser."""
        self.armed_at = self.clock() + (0.0 if self.in_minecraft() else self.countdown_s)

    def in_minecraft(self) -> bool:
        """The focused window's title starts with the window word ("Minecraft") - Fabric / Forge / vanilla titles do."""
        from rl.screen_vision import title_matches
        return title_matches(self.backend.foreground_title(), self.window_word)

    def input_ready(self) -> bool:
        """Minecraft is focused AND the mouse is grabbed (a visible cursor means Esc menu / inventory / chat)."""
        return self.in_minecraft() and bool(getattr(self.backend, "cursor_locked", lambda: True)())

    def start(self) -> None:
        self.active = True
        self.focused = self.input_ready()  # "in control" at once when the game is already in front
        self.arm()
        self.started_at = time.perf_counter()
        self.startup_ms = None
        self.pitch_total = 0.0  # the level the search returns to is the pitch you had when control started

    def stop(self) -> None:
        """Release every key and mouse button and hand manual control back."""
        self.active = False
        self.release()

    def prewarm(self, infer=None) -> float:
        """Pre-warmed startup: run the detector, the ego-motion check and (when given) one inference on blank data while still on
        standby, so the first real frame after F8 / F9 pays no first-call cost. Returns the milliseconds it took."""
        t0 = time.perf_counter()
        try:
            import numpy as np
            from rl.screen_vision import detect_target, ego_motion
            blank = np.zeros((270, 480, 3), np.uint8)
            blank[135:] = (60, 150, 70)
            detect_target(blank, static_filter=True)
            ego_motion(blank, blank, 0.01)
        except Exception:  # warming is optional: a missing OpenCV is reported by the pipeline itself
            pass
        if infer is not None:
            try:
                infer()
            except Exception:
                pass
        self.warm_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return self.warm_ms

    # ---- status -----------------------------------------------------------------------------------
    def countdown_left(self) -> float:
        return max(0.0, self.armed_at - self.clock())

    def status(self) -> str:
        if not self.active:
            return "standby - press F8 / F9 in Minecraft or click Start Screen Control"
        if self.countdown_left() > 0:
            return f"starting in {self.countdown_left():.0f}s - click into Minecraft"
        if not self.focused:
            return FOCUS_HINT
        return f"in control, idle: {self.reason}" if self.reason else "in control"

    def take_warning(self) -> str | None:
        """A new problem (window lost focus, input blocked) exactly once, for the terminal and the dashboard."""
        if self.warning and self.warning != self._announced:
            self._announced = self.warning
            return self.warning
        if not self.warning:
            self._announced = None
        return None

    def startup_check(self) -> str | None:
        """Can this process inject input at all? (False when Minecraft runs elevated and this does not.)"""
        check = getattr(self.backend, "check", None)
        if check is not None and not check():
            return ("Windows blocked the input injection (SendInput failed). Run Minecraft and MC-RL-bot at the same privilege level "
                    "(not 'Run as administrator' for only one of them).")
        return None

    def self_test(self, sleep=time.sleep, wait_s: float = 8.0) -> tuple[bool, str]:
        """Test Move: a safe ~1 s camera nudge (right, then back) plus one jump tap, to prove injection works before any brain does."""
        deadline = self.clock() + wait_s
        while not self.in_minecraft():
            if self.clock() >= deadline:
                return False, f"Test Move: the Minecraft window was not focused within {wait_s:.0f}s (focused: '{self.backend.foreground_title()[:40]}'). Click into Minecraft after pressing Test Move."
            sleep(0.1)
        was_active = self.active
        self.release()
        fails = getattr(self.backend, "failures", 0)
        total = TEST_TURN_DEG * self.cpd
        sent_x = 0
        try:
            self._press("jump", True)
            for i in range(TEST_STEPS * 2):
                target = round(total * (i + 1) / TEST_STEPS) if i < TEST_STEPS else round(total * (2 * TEST_STEPS - i - 1) / TEST_STEPS)
                self.backend.move(target - sent_x, 0)
                sent_x = target
                if i == 1:
                    self._press("jump", False)
                sleep(0.05)
        finally:
            self._press("jump", False)
            self.active = was_active
        if getattr(self.backend, "failures", 0) > fails:
            return False, "Test Move failed: Windows refused the input (Minecraft is probably running as administrator). Run both at the same privilege level."
        return True, (f"Test Move sent: the camera turned about {TEST_TURN_DEG:.0f}° right and back, and jump was tapped. "
                      "If Minecraft did not react, make sure the game window (not a menu) was focused with your mouse grabbed.")

    def poll_hotkey(self) -> str | None:
        """F8 / F9 toggle control: 'started' (only while Minecraft is focused), 'stopped', or None. Esc while in control:
        'escaped' (every input released at once, control stays off until F8 / F9)."""
        esc = getattr(self.backend, "escape_pressed", None)
        if esc is not None and esc() and self.active:
            self.stop()
            return "escaped"
        if not getattr(self.backend, "hotkey_pressed", self.backend.f8_pressed)():
            return None
        if self.active:
            self.stop()
            return "stopped"
        if self.in_minecraft():
            self.start()
            return "started"
        return None

    def binds_info(self) -> dict:
        from rl.keybinds import describe
        return describe(self.keymap)

    def charge(self, now: float | None = None) -> float:
        """Attack cooldown progress 0-1 since our last click (the axe recharges slower than the sword)."""
        now = self.clock() if now is None else now
        full = self.axe_cooldown_s if self.me.slot == 2 else self.cooldown_s
        return min(1.0, max(0.0, (now - self.last_click) / max(full, 1e-3)))

    def patch_obs(self, row) -> None:
        """Fill in what only this side knows: the attack cooldown since our last click."""
        row[OBS_INDEX["cooldown"]] = round(self.charge() * 10000) / 10000
        row[OBS_INDEX["busy"]] = 0.0

    # ---- input ------------------------------------------------------------------------------------
    def _press(self, action: str, down: bool) -> None:
        """Send the real bound input for an action (a keyboard key or a mouse button)."""
        bind = self.binds.get(action)
        if bind is None:
            return
        if bind[0] == "key":
            self.backend.key(bind[1], down)
        else:
            self.backend.button(bind[1], down)

    def release(self) -> None:
        for k in list(self.held):
            self._press(k, False)
        self.held.clear()
        if self.right_down:
            self._press("use", False)
            self.right_down = False
        self.v_yaw = self.v_pitch = 0.0
        self._slices = []
        if self.search.cancel() and self.pipeline is not None:
            self.pipeline.track_ego = False

    def _move(self, dx: int, dy: int) -> None:
        if dx or dy:
            self.backend.move(dx, dy)
            self.turn_deg += -dx / self.cpd  # mouse left (negative dx) = +yaw
            self.pitch_deg += -dy / self.cpd
            self.pitch_total = max(-90.0, min(90.0, self.pitch_total - dy / self.cpd))
            if self.startup_ms is None and self.started_at is not None:
                self.startup_ms = round((time.perf_counter() - self.started_at) * 1000.0, 1)

    def _flush_slices(self) -> None:
        """Whatever is left of the previous tick's turn goes out now: every tick's full turn is always delivered."""
        while self._slices:
            self._move(*self._slices.pop(0))

    def subtick(self) -> bool:
        """Between policy steps: send the next mouse slice of this tick's turn. True when one was sent."""
        if not self._slices or not self.active or not self.focused:
            return False
        self._move(*self._slices.pop(0))
        return True

    def _set_keys(self, want: set[str]) -> None:
        for k in sorted(self.held - want):
            self._press(k, False)
        for k in sorted(want - self.held):
            self._press(k, True)
        if want and self.startup_ms is None and self.started_at is not None:
            self.startup_ms = round((time.perf_counter() - self.started_at) * 1000.0, 1)
        self.held = set(want)

    def _queue_turn(self, yaw_deg: float, pitch_deg: float) -> None:
        """One tick's camera turn (degrees, + = left / up) -> whole mouse counts, at most max_turn_deg_per_frame per captured
        frame, split into `subticks` slices: the first goes out now, subtick() sends the rest."""
        from rl.screen_track import limit_turn
        frames = max(1.0, self.fps / 20.0)
        yaw_deg, pitch_deg = limit_turn(yaw_deg, pitch_deg, self.max_turn_frame * frames)
        # mineflayer convention: +yaw turns left, +pitch looks up -> mouse left / up (negative dx / dy)
        fx = -yaw_deg * self.cpd + self.rest_x
        fy = -pitch_deg * self.cpd + self.rest_y
        dx, dy = int(round(fx)), int(round(fy))
        self.rest_x, self.rest_y = fx - dx, fy - dy
        n = self.subticks  # whole-count slices: their sum is exactly (dx, dy), so the GCD grid and the total stay exact
        cuts = [(round(dx * (i + 1) / n) - round(dx * i / n), round(dy * (i + 1) / n) - round(dy * i / n)) for i in range(n)]
        self._move(*cuts[0])
        self._slices = [c for c in cuts[1:]]

    # ---- Roam / Hunter search ---------------------------------------------------------------------
    def _search_tick(self, now: float, reason: str | None) -> None:
        """No target past the lock hysteresis: one tick of the sweep (camera, W + Sprint, jumps, wall-stall avoidance)."""
        self._flush_slices()
        fresh = not self.search.active
        if self.right_down:
            self._press("use", False)
            self.right_down = False
        if fresh:
            self.v_yaw = self.v_pitch = 0.0
            if self.me.slot not in (1, 2):  # roam with a weapon in hand: back to the sword (slot 1)
                self._press("slot1", True)
                self._press("slot1", False)
                self.me.select(1)
        if self.pipeline is not None:
            self.pipeline.track_ego = True
            self.search.note_motion(getattr(self.pipeline, "ego_motion", None), now)
        out = self.search.step(now, self.pitch_total)
        self._set_keys(set(out["keys"]))
        self._queue_turn(out["yaw"], out["pitch"])
        self.me.tick(set(out["keys"]), False, now)
        self.reason = f"roaming ({out['phase'].replace('_', ' ')})" + (f" - {reason}" if reason else "")

    def on_frame(self) -> bool:
        """A newly processed frame between policy steps: a target on it cancels the search at once (no more sweep slices, every
        search key released) and the brain takes over on the next step. Also feeds the wall-stall check. True when cancelled."""
        pipe = self.pipeline
        if pipe is None or not self.search.active:
            return False
        if getattr(pipe, "detection", None) is None:
            self.search.note_motion(getattr(pipe, "ego_motion", None), self.clock())
            return False
        seen = getattr(pipe, "detected_at", None)
        self.release()  # also cancels the search and stops the ego-motion check
        if seen is not None:
            self.cancel_ms = round((time.perf_counter() - seen) * 1000.0, 3)
        self.reason = None
        return True

    def roam_info(self) -> dict:
        """Roam / Hunter + Creator HUD numbers for the dashboard and the overlay."""
        pipe = self.pipeline
        return {**self.search.info(), "auto_search": self.auto_search, "cancel_ms": self.cancel_ms, "startup_ms": self.startup_ms,
                "warm_ms": self.warm_ms, "clicks": self.clicks, "hits": self.target_clicks,
                "hit_pct": round(100.0 * self.target_clicks / self.clicks) if self.clicks else None,
                "session_s": None if self.started_at is None or not self.active else round(time.perf_counter() - self.started_at),
                "max_turn_deg_per_frame": self.max_turn_frame, "aim_smoothing": self.aim_smoothing,
                "static_rejected": (getattr(pipe, "stats", None) or {}).get("static", 0) if pipe is not None else 0}

    def set_roam(self, auto_search=None) -> bool:
        """Dashboard Auto Search toggle (live): switching it off stops a running search and releases its keys."""
        if auto_search is not None:
            self.auto_search = bool(auto_search)
            if not self.auto_search and self.search.active:
                self.release()
        return self.auto_search

    def keys(self) -> dict:
        """Virtual keystroke indicators for the dashboard (W A S D SPRINT JUMP LMB RMB)."""
        h = self.held
        return {"w": "forward" in h, "a": "left" in h, "s": "back" in h, "d": "right" in h,
                "sprint": "sprint" in h, "jump": "jump" in h,
                "lmb": self.clock() - self.last_click < 0.15, "rmb": bool(self.right_down)}

    def _clean_action(self, action):
        """Nine finite ints with the camera bins inside their tables, or None for an unusable action."""
        try:
            a = [int(x) for x in action]
        except (TypeError, ValueError, OverflowError):  # NaN / inf / not a sequence
            return None
        if len(a) < 9:
            return None
        a = a[:9]
        a[5] = max(0, min(len(self.yaw_bins) - 1, a[5]))
        a[6] = max(0, min(len(self.pitch_bins) - 1, a[6]))
        return a

    def apply(self, action, reason: str | None = None, lost: bool = False) -> None:
        """One policy action (MultiDiscrete list) -> input. None (paused, no frame) releases everything; None with `lost` (no
        target past the lock hysteresis) runs the Roam / Hunter search instead while screen.auto_search is on."""
        if not self.active or self.countdown_left() > 0:
            return
        was = self.focused
        self.focused = self.input_ready()
        self.reason = reason if action is None else None
        if not self.focused:
            if was or self.warning is None:
                self.warning = f"{FOCUS_HINT} (current window: '{self.backend.foreground_title()[:40]}'). {RAW_INPUT_NOTE}"
        elif self.warning and "Focus Minecraft" in self.warning:
            self.warning = None
        if getattr(self.backend, "failures", 0) > self._fails:
            self._fails = getattr(self.backend, "failures", 0)
            self.warning = "Windows blocked some input (SendInput failed): run Minecraft and MC-RL-bot at the same privilege level."
        now = self.clock()
        if action is None and lost and self.focused and self.auto_search:
            self._search_tick(now, reason)
            return
        if action is None or not self.focused:
            self.release()
            self.me.tick(set(), False, now)
            return
        if self.search.active:  # the brain sees a target again
            self.release()
        a = self._clean_action(action)
        if a is None:  # malformed policy output: release everything instead of crashing the control loop
            self.release()
            self.me.tick(set(), False, now)
            return
        self._flush_slices()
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

        # Humanised mouse: ease toward the requested turn (screen.aim_smoothing), clamp snaps, carry sub-count remainders.
        self.v_yaw += self.accel * (self.yaw_bins[a[5]] - self.v_yaw)
        self.v_pitch += self.accel * (self.pitch_bins[a[6]] - self.v_pitch)
        self.v_yaw = max(-self.max_yaw, min(self.max_yaw, self.v_yaw))
        self.v_pitch = max(-self.max_pitch, min(self.max_pitch, self.v_pitch))
        if self.jitter:  # Human-Like Pro: a hand is never perfectly steady while it turns
            self.v_yaw += self.rng.gauss(0.0, self.jitter) * abs(self.v_yaw)
            self.v_pitch += self.rng.gauss(0.0, self.jitter) * abs(self.v_pitch)
        self._queue_turn(self.v_yaw, self.v_pitch)

        if 1 <= a[8] <= 9:  # item action n = hotbar slot n (bot/kit.js ITEM_ACTIONS)
            slot = f"slot{a[8]}"
            self._press(slot, True)
            self._press(slot, False)
            self.me.select(a[8])
        right = a[7] == 1 and a[4] != 1  # shield (sword / axe in hand) or use the selected item
        if right != self.right_down:
            self._press("use", right)
            self.right_down = right
            if right:
                self.me.use_item(now)
        self.me.tick(want, right and self.me.shield and self.me.slot in (1, 2), now)
        if a[4] == 1 and now - self.last_click >= CLICK_GAP_S:
            charge = self.charge(now)
            self._press("attack", True)
            self._press("attack", False)
            self.last_click = now
            self.clicks += 1
            ob = getattr(self.pipeline, "observer", None) if self.pipeline is not None else None
            if ob is not None and ob.on_crosshair(now):
                self.target_clicks += 1
                ob.register_hit(now, charge)  # the target's hurt / health estimate (the screen shows no damage numbers)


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
        for fn, args in (("GetWindowRect", (wintypes.HWND, ctypes.POINTER(wintypes.RECT))), ("GetClientRect", (wintypes.HWND, ctypes.POINTER(wintypes.RECT))),
                         ("ClientToScreen", (wintypes.HWND, ctypes.POINTER(wintypes.POINT)))):
            getattr(self.user32, fn).argtypes = args  # 64-bit window handles must not be truncated to int
        for vk in (VK_F8, VK_F9, VK_ESCAPE):
            self.user32.GetAsyncKeyState(vk)  # clear the "pressed since last call" bit

    failures = 0

    def _send(self, inp) -> bool:
        ok = self.user32.SendInput(1, self.ct.byref(inp), self.ct.sizeof(inp)) == 1  # 0 = blocked (UIPI / elevated game)
        if not ok:
            self.failures += 1
        return ok

    def check(self) -> bool:
        """A no-op relative move: proves SendInput is accepted without touching the camera."""
        return self._send(self.INPUT(type=0, mi=self.MOUSEINPUT(**mouse_move_payload(0, 0))))

    def key(self, scan: int, down: bool) -> None:
        self._send(self.INPUT(type=1, ki=self.KEYBDINPUT(**key_payload(scan, down))))

    def move(self, dx: int, dy: int) -> None:
        self._send(self.INPUT(type=0, mi=self.MOUSEINPUT(**mouse_move_payload(dx, dy))))  # relative camera delta through real SendInput

    def button(self, which: str, down: bool) -> None:
        flags = {"left": (0x0002, 0x0004), "right": (0x0008, 0x0010), "middle": (0x0020, 0x0040), "x1": (0x0080, 0x0100), "x2": (0x0080, 0x0100)}
        data = {"x1": 1, "x2": 2}.get(which, 0)  # XBUTTON1 / XBUTTON2
        self._send(self.INPUT(type=0, mi=self.MOUSEINPUT(0, 0, data, flags[which][0 if down else 1], 0, 0)))

    def cursor_locked(self) -> bool:
        """True while Minecraft has grabbed the mouse (GetCursorInfo reports a hidden cursor: no menu / Esc / chat open)."""
        from ctypes import wintypes

        class CURSORINFO(self.ct.Structure):
            _fields_ = [("cbSize", wintypes.DWORD), ("flags", wintypes.DWORD), ("hCursor", wintypes.HANDLE), ("ptScreenPos", wintypes.POINT)]

        ci = CURSORINFO()
        ci.cbSize = self.ct.sizeof(CURSORINFO)
        if not self.user32.GetCursorInfo(self.ct.byref(ci)):
            return True  # cannot tell: do not block
        return not (ci.flags & 1)  # CURSOR_SHOWING

    def escape_pressed(self) -> bool:
        return bool(self.user32.GetAsyncKeyState(VK_ESCAPE) & 0x8001)

    def hotkey_pressed(self) -> bool:
        """F8 or F9, polled globally (works while Minecraft has the focus). Both keys are always read so neither stays latched."""
        hits = [bool(self.user32.GetAsyncKeyState(vk) & 0x8001) for vk in (VK_F8, VK_F9)]
        return any(hits)

    f8_pressed = hotkey_pressed

    def foreground_title(self) -> str:
        hwnd = self.user32.GetForegroundWindow()
        if not hwnd:
            return ""
        buf = self.ct.create_unicode_buffer(256)
        self.user32.GetWindowTextW(hwnd, buf, 256)
        return buf.value

    def client_rect(self):
        """(left, top, width, height) of the focused window's client area in physical screen pixels (what mss captures)."""
        from rl.screen_vision import client_area
        return client_area(self.user32, self.user32.GetForegroundWindow(), self.ct)


def make_screen_controller(settings: dict, active: bool = True, source=None) -> ScreenController:
    """Controller + the vision pipeline that feeds it. `source` replaces the live window capture (tests / dry runs)."""
    from rl.screen_vision import Observer, Pipeline, ensure_dependencies, ensure_fast_capture, make_capture
    ensure_dependencies()  # pip-installs mss / opencv-python-headless once if they are missing
    if os.name != "nt" and not os.environ.get("MCPVP_FAKE_SCREEN"):
        raise ScreenError(f"Screen control works on Windows only (this is {sys.platform}). Use 1v1 Match with Me (Human Player) instead.")
    if os.name != "nt":
        backend = _NullInput()  # MCPVP_FAKE_SCREEN=1: dry run for testing on Linux / macOS
    else:
        from rl.screen_vision import enable_dpi_awareness
        enable_dpi_awareness()  # physical pixels everywhere: the capture rectangle and the SendInput deltas must agree
        backend = WindowsInput()
    sc = settings.get("screen", {})
    keymap = load_keybinds(settings)
    if keymap.get("raw_mouse_input"):
        print(f"[screen] {RAW_INPUT_WARNING}")
    ctl = ScreenController(settings, backend, keymap=keymap, active=active)
    fov = float(sc.get("fov") or keymap.get("fov") or 70.0)
    if source is None:
        if str(sc.get("capture", "auto")).lower() in ("auto", "dxcam"):
            ensure_fast_capture()  # Windows only, optional
        if not hasattr(backend, "client_rect"):
            raise ScreenError("Screen Control needs the Windows screen capture; this dry run has no window to capture.")
        source = make_capture(backend, ctl.fps, ctl.window_word, sc.get("capture", "auto"))
    observer = Observer(settings["env"]["obs_dim"], fov, tracking=str(sc.get("tracking", "kalman")), kit=ctl.me.kit,
                        fov_effect=float(keymap.get("fov_effect", 1.0)), lock_hysteresis_s=lock_hysteresis_s(sc))
    observer.me = ctl.me  # one body: the controller dead-reckons it from the keys it presses, the observation reads it
    ctl.pipeline = Pipeline(source, observer, bool(sc.get("require_nameplate", False)),
                            int(sc.get("detect_width", 320)), int(sc.get("gui_scale") or keymap.get("gui_scale") or 0),
                            static_filter=bool(sc.get("static_filter", True)))
    return ctl


def lock_hysteresis_s(screen_settings: dict | None) -> float:
    """screen.lock_hysteresis_ms (default 350) in seconds, kept within 50-2000 ms."""
    try:
        ms = float((screen_settings or {}).get("lock_hysteresis_ms", 350))
    except (TypeError, ValueError):
        ms = 350.0
    return max(50.0, min(2000.0, ms if math.isfinite(ms) else 350.0)) / 1000.0


class _NullInput:
    def key(self, scan, down):
        pass

    def move(self, dx, dy):
        pass

    def button(self, which, down):
        pass

    failures = 0

    def check(self):
        return True

    def f8_pressed(self):
        return False

    def foreground_title(self):
        return "Minecraft* 1.21.11 (dry run)"
