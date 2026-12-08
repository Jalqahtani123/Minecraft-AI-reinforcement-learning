"""Always-on-top Screen Control HUD, drawn over YOUR Minecraft window (never over the dashboard).

screen.overlay.mode
  full  (default on Windows) a transparent, click-through canvas exactly over Minecraft's client area:
        ACTIVE [F8] / PAUSED [F8], brain + Elo, capture FPS + vision ms, the target box with its confidence and distance,
        an aim line from the crosshair to the aim point, the weapon cooldown bar under the crosshair and the pressed keys.
  pill  a small borderless pill in a screen corner: status | brain + Elo | LOCKED / ROAMING / SEARCHING | cooldown bar.

screen.creator_hud (default true, full mode): a YouTube-style lower third for recordings - "MC-RL-bot AI" with a LOCKED ON /
ROAMING / PAUSED chip, brain + Elo, hits on target / swings (hit %), the session clock, and while the Roam / Hunter search runs a
sweep gauge (where the camera points inside its +-85 degree sweep). Toggled live from the dashboard (set_creator).

Settings `screen.overlay` {enabled (default true), mode full | pill, corner (pill) top-right | top-left | bottom-right |
bottom-left, opacity}. The HUD is a tkinter window on its own daemon thread (`overrideredirect`, `-topmost`); on Windows the
full canvas uses a colour key (`-transparentcolor`) so everything not drawn is see-through, and both modes are made
click-through and kept out of the taskbar and Alt+Tab (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW |
WS_EX_NOACTIVATE), so the HUD never takes the focus or a click from the game. Elsewhere (no colour key) `full` falls back to
the pill. It is a clean no-op (NullOverlay) when it is turned off, `MCRL_OVERLAY=off`, tkinter is missing, there is no
display (headless Linux, a cloud box, a test run) or on macOS (Tk must own the main thread there). The HUD only shows what
the play loop hands it (`update(overlay_state(...))`): it reads nothing and presses nothing, and a drawing error never stops
Screen Control.
"""
from __future__ import annotations

import os
import sys
import threading

CORNERS = ("top-right", "top-left", "bottom-right", "bottom-left")
MODES = ("full", "pill")
DEFAULTS = {"enabled": True, "mode": "full", "corner": "top-right", "opacity": 0.88}
GREEN, AMBER, CYAN, DIM, BG = "#34d399", "#fbbf24", "#38d6f0", "#9aa7b8", "#0b1220"
KEY = "#010203"  # colour key of the full canvas: every pixel of this colour is transparent (Windows -transparentcolor)
SIZE = (300, 58)  # px (pill)
MARGIN = 14
REFRESH_MS = 100  # 10 Hz is plenty for a status pill
FULL_REFRESH_MS = 33  # the full canvas follows the target box at ~30 Hz
KEY_CAPS = (("w", "W"), ("a", "A"), ("s", "S"), ("d", "D"), ("sprint", "SPRINT"), ("jump", "JUMP"), ("lmb", "LMB"), ("rmb", "RMB"))


def overlay_cfg(settings: dict) -> dict:
    sc = (settings or {}).get("screen") or {}
    cfg = {**DEFAULTS, **(sc.get("overlay") or {})}
    cfg["creator_hud"] = bool(sc.get("creator_hud", True))
    if cfg["corner"] not in CORNERS:
        cfg["corner"] = DEFAULTS["corner"]
    if cfg["mode"] not in MODES:
        cfg["mode"] = DEFAULTS["mode"]
    try:
        cfg["opacity"] = min(1.0, max(0.3, float(cfg["opacity"])))
    except (TypeError, ValueError):
        cfg["opacity"] = DEFAULTS["opacity"]
    return cfg


def overlay_state(screen, brain: str | None, elo, paused: bool = False) -> dict:
    """What the pill shows, from the ScreenController (pure: unit-tested)."""
    active = bool(getattr(screen, "active", False)) and not paused
    pipe = getattr(screen, "pipeline", None)
    found = getattr(pipe, "detection", None) is not None if pipe is not None else False
    search = getattr(screen, "search", None)
    roaming = bool(getattr(search, "active", False)) and active and not found
    cd_s = float(getattr(screen, "cooldown_s", 0.625) or 0.625)
    clock = getattr(screen, "clock", None)
    since = (clock() - float(getattr(screen, "last_click", -1e9))) if callable(clock) else cd_s
    try:
        elo_text = "--" if elo is None else str(int(round(float(elo))))
    except (TypeError, ValueError):
        elo_text = "--"
    return {
        "status": "ACTIVE" if active else "PAUSED [F8]",
        "color": GREEN if active else AMBER,
        "brain": str(brain or "--"),
        "elo": elo_text,
        "lock": "LOCKED" if found else "ROAMING" if roaming else "SEARCHING",
        "cooldown": round(min(1.0, max(0.0, since / cd_s)), 3),
    }


def overlay_frame(screen, brain: str | None, elo, paused: bool = False) -> dict:
    """overlay_state plus what the full canvas draws: client rect, capture FPS / vision ms, target box, confidence, distance,
    pressed keys. Fail-safe: anything unreadable is simply left out (the HUD never stops Screen Control)."""
    try:
        out = overlay_state(screen, brain, elo, paused)
    except Exception:  # an unreadable controller: show "paused" rather than nothing
        return {"status": "PAUSED [F8]", "color": AMBER, "brain": str(brain or "--"), "elo": "--", "lock": "SEARCHING",
                "cooldown": 0.0, "keys": {}}
    try:
        charge = getattr(screen, "charge", None)
        if callable(charge):
            out["cooldown"] = round(float(charge()), 3)  # the axe recharges slower than the sword
    except Exception:
        pass
    pipe = getattr(screen, "pipeline", None)
    try:
        src = getattr(pipe, "source", None)
        rect = getattr(src, "rect", None)
        out["client"] = [int(v) for v in rect] if rect else None
        mf = getattr(src, "measured_fps", None)
        out["fps"] = round(float(mf())) if callable(mf) else None
        ms = getattr(pipe, "step_ms", None)
        out["ms"] = None if ms is None else round(float(ms), 1)
        det = getattr(pipe, "detection", None)
        if det is not None:
            out["box"] = [float(det.x0), float(det.y0), float(det.x1), float(det.y1), int(det.frame_w), int(det.frame_h)]
            out["confidence"] = round(float(det.score), 2)
            ob = getattr(pipe, "observer", None)
            dist = None
            if ob is not None:
                est = ob.tracker.estimate(screen.clock()).get("dist") if hasattr(ob, "tracker") else None
                dist = est[0] if est else None
            if dist is None:
                from rl.screen_vision import measure
                dist = measure(det)["dist"]
            out["distance"] = round(float(dist), 1)
    except Exception:
        pass
    try:
        keys = getattr(screen, "keys", None)
        out["keys"] = dict(keys()) if callable(keys) else {}
    except Exception:
        out["keys"] = {}
    try:
        roam = getattr(screen, "roam_info", None)
        if callable(roam):
            out["roam"] = dict(roam())
    except Exception:
        pass
    return out


def lock_color(lock: str) -> str:
    return CYAN if lock == "LOCKED" else AMBER if lock == "ROAMING" else DIM


def _clock(seconds) -> str:
    try:
        t = max(0, int(seconds))
    except (TypeError, ValueError):
        return "--:--"
    return f"{t // 60:02d}:{t % 60:02d}"


def creator_scene(s: dict, w: int, h: int) -> list:
    """Creator HUD (screen.creator_hud): the lower third + the sweep gauge, as draw primitives (pure: unit-tested)."""
    out = []
    roam = s.get("roam") or {}
    lock = str(s.get("lock", "SEARCHING"))
    paused = "PAUSED" in str(s.get("status", ""))
    chip, chip_color = ("PAUSED", DIM) if paused else ("LOCKED ON", CYAN) if lock == "LOCKED" else ("ROAMING", AMBER) if lock == "ROAMING" else ("SEARCHING", DIM)
    x0, y1 = 12, h - 50
    y0 = y1 - 66
    out.append(("rect", x0, y0, x0 + 300, y1, {"fill": BG, "outline": chip_color, "width": 2}))
    out.append(("rect", x0, y0, x0 + 6, y1, {"fill": chip_color, "outline": ""}))
    out.append(("text", x0 + 16, y0 + 15, "MC-RL-bot AI", {"fill": "#ffffff", "anchor": "w", "font": ("Segoe UI", 13, "bold")}))
    out.append(("rect", x0 + 200, y0 + 6, x0 + 292, y0 + 25, {"fill": chip_color, "outline": ""}))
    out.append(("text", x0 + 246, y0 + 15, chip, {"fill": BG, "anchor": "center", "font": ("Segoe UI", 9, "bold")}))
    out.append(("text", x0 + 16, y0 + 36, f"{str(s.get('brain', '--'))[:22]}  \u00b7  Elo {s.get('elo', '--')}",
                {"fill": "#e5edf7", "anchor": "w", "font": ("Segoe UI", 10)}))
    hits, clicks = roam.get("hits") or 0, roam.get("clicks") or 0
    pct = roam.get("hit_pct")
    line = f"Hits {hits}/{clicks}" + (f" ({pct}%)" if pct is not None else "") + f"  \u00b7  {_clock(roam.get('session_s'))}"
    if roam.get("searches"):
        line += f"  \u00b7  {roam['searches']} search{'es' if roam['searches'] != 1 else ''}"
    out.append(("text", x0 + 16, y0 + 54, line, {"fill": DIM, "anchor": "w", "font": ("Consolas", 9)}))
    if roam.get("active"):  # sweep gauge, top centre: where the camera points inside the +-sweep
        cx = w / 2.0
        half = 90.0
        sweep = float(roam.get("sweep_deg") or 85.0) or 85.0
        off = max(-1.0, min(1.0, float(roam.get("offset") or 0.0) / sweep))
        out.append(("line", cx - half, 22, cx + half, 22, {"fill": "#24324a", "width": 3}))
        mx = cx - off * half  # + offset = turned left
        out.append(("oval", mx - 5, 17, mx + 5, 27, {"fill": AMBER, "outline": ""}))
        out.append(("text", cx, 38, f"ROAMING \u00b7 {str(roam.get('phase') or 'sweep').replace('_', ' ')}",
                    {"fill": AMBER, "anchor": "center", "font": ("Segoe UI", 9, "bold")}))
    return out


def overlay_scene(s: dict, w: int, h: int) -> list:
    """The full canvas for a w x h Minecraft client area, as draw primitives (pure: unit-tested):
    ("text", x, y, text, opts) | ("rect", x0, y0, x1, y1, opts) | ("line", x0, y0, x1, y1, opts) | ("oval", x0, y0, x1, y1, opts)."""
    out = []
    color = s.get("color", AMBER)
    status = str(s.get("status", "PAUSED [F8]"))
    if "[F8]" not in status:
        status += " [F8]"
    # status panel, top-left
    out.append(("rect", 10, 10, 292, 78, {"fill": BG, "outline": "#24324a"}))
    out.append(("oval", 20, 20, 30, 30, {"fill": color, "outline": ""}))
    out.append(("text", 38, 25, status, {"fill": color, "anchor": "w", "font": ("Segoe UI", 10, "bold")}))
    lock = str(s.get("lock", "SEARCHING"))
    out.append(("text", 282, 25, lock, {"fill": lock_color(lock), "anchor": "e", "font": ("Segoe UI", 9, "bold")}))
    out.append(("text", 20, 45, f"{str(s.get('brain', '--'))[:24]}  Elo {s.get('elo', '--')}", {"fill": "#e5edf7", "anchor": "w", "font": ("Segoe UI", 9)}))
    fps, ms = s.get("fps"), s.get("ms")
    perf = f"{'--' if fps is None else fps} FPS  \u00b7  {'--' if ms is None else f'{ms:.1f}'} ms"
    out.append(("text", 20, 64, perf, {"fill": DIM, "anchor": "w", "font": ("Consolas", 9)}))
    cx, cy = w / 2.0, h / 2.0
    box = s.get("box")
    if box:
        fw, fh = max(1, box[4]), max(1, box[5])
        sx, sy = w / fw, h / fh
        x0, y0, x1, y1 = box[0] * sx, box[1] * sy, box[2] * sx, box[3] * sy
        out.append(("rect", x0, y0, x1, y1, {"outline": CYAN, "width": 2}))
        label = f"{round(100 * float(s.get('confidence') or 0))}%"
        if s.get("distance") is not None:
            label += f"  \u00b7  {float(s['distance']):.1f} m"
        out.append(("text", x0, max(12, y0 - 10), label, {"fill": CYAN, "anchor": "w", "font": ("Segoe UI", 9, "bold")}))
        ax, ay = (x0 + x1) / 2.0, y0 + 0.3 * (y1 - y0)  # aim point: the upper chest
        out.append(("line", cx, cy, ax, ay, {"fill": GREEN if x0 <= cx <= x1 and y0 <= cy <= y1 else AMBER, "width": 1}))
    # cooldown bar under the crosshair
    cd = max(0.0, min(1.0, float(s.get("cooldown", 0.0) or 0.0)))
    out.append(("rect", cx - 40, cy + 22, cx + 40, cy + 26, {"fill": "#1f2a3a", "outline": ""}))
    out.append(("rect", cx - 40, cy + 22, cx - 40 + 80 * cd, cy + 26, {"fill": GREEN if cd >= 0.9 else AMBER, "outline": ""}))
    # pressed keys, bottom-left above the hotbar line
    keys = s.get("keys") or {}
    x = 12
    y = h - 40
    for k, cap in KEY_CAPS:
        on = bool(keys.get(k))
        wcap = 18 if len(cap) == 1 else 9 * len(cap) + 6
        out.append(("rect", x, y, x + wcap, y + 20, {"fill": GREEN if on else BG, "outline": "#24324a"}))
        out.append(("text", x + wcap / 2.0, y + 10, cap, {"fill": BG if on else DIM, "anchor": "center", "font": ("Segoe UI", 8, "bold")}))
        x += wcap + 4
    if s.get("creator"):
        out.extend(creator_scene(s, w, h))
    return out


def placement(corner: str, screen_w: int, screen_h: int, size=SIZE, margin=MARGIN) -> tuple[int, int]:
    """Top-left pixel of the pill for a corner of a screen_w x screen_h display."""
    w, h = size
    x = margin if corner.endswith("left") else screen_w - w - margin
    y = margin if corner.startswith("top") else screen_h - h - margin - 48  # keep clear of a bottom taskbar
    return max(0, x), max(0, y)


def headless_reason(env=None, platform: str | None = None) -> str | None:
    """Why no window can be shown here, or None."""
    env = os.environ if env is None else env
    platform = platform or sys.platform
    if str(env.get("MCRL_OVERLAY", "")).lower() in ("off", "0", "false", "no"):
        return "turned off (MCRL_OVERLAY=off)"
    if platform == "darwin":
        return "not on macOS (Tk must own the main thread)"
    if not platform.startswith("win") and not (env.get("DISPLAY") or env.get("WAYLAND_DISPLAY")):
        return "no display"
    return None


class NullOverlay:
    """The overlay where none can be shown: every call is a no-op."""

    enabled = False
    reason = None

    def start(self):
        return self

    def update(self, state: dict) -> None:
        pass

    def set_creator(self, on: bool) -> bool:
        return False

    def stop(self) -> None:
        pass


class ScreenOverlay:
    """The tkinter pill on its own thread. `update()` only stores the newest state; the Tk thread draws it every 100 ms."""

    enabled = True

    def __init__(self, cfg: dict, tk_module=None):
        self.cfg = cfg
        self.full = cfg.get("mode") == "full"
        self.creator = bool(cfg.get("creator_hud", True))
        self.tk = tk_module
        self.state: dict | None = None
        self.reason = None
        self.draw_errors = 0
        self._rect = None
        self._shown = True
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.root = None

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="screen-overlay", daemon=True)
            self._thread.start()
        return self

    def update(self, state: dict) -> None:
        self.state = {**state, "creator": self.creator}

    def set_creator(self, on: bool) -> bool:
        """Creator HUD on / off, live (dashboard Screen Control panel)."""
        self.creator = bool(on)
        if self.state is not None:
            self.state = {**self.state, "creator": self.creator}
        return self.creator

    def stop(self) -> None:
        self._stop.set()
        t = self._thread
        if t is not None and t is not threading.current_thread():
            t.join(timeout=2.0)

    # ---- the Tk thread ----------------------------------------------------------------------------
    def _run(self) -> None:
        try:
            self._build()
            self.root.after(FULL_REFRESH_MS if self.full else REFRESH_MS, self._tick)
            self.root.mainloop()
        except Exception as exc:  # no display after all, Tk errors...: the HUD is optional, Screen Control goes on
            self.reason = f"overlay unavailable: {exc}"
            self.enabled = False
        finally:
            try:
                if self.root is not None:
                    self.root.destroy()
            except Exception:
                pass
            self.root = None

    def _build(self) -> None:
        tk = self.tk
        if tk is None:
            import tkinter as tk  # noqa: N813 - only on a machine with a display
            self.tk = tk
        root = tk.Tk()
        self.root = root
        root.withdraw()
        root.overrideredirect(True)
        root.attributes("-topmost", True)
        try:
            root.attributes("-alpha", self.cfg["opacity"])
        except Exception:
            pass
        bg = BG
        if self.full:
            bg = KEY
            root.attributes("-transparentcolor", KEY)  # raises where there is no colour key: _run reports it, the game goes on
            w, h = 640, 360
            root.geometry(f"{w}x{h}+0+0")
        else:
            w, h = SIZE
            x, y = placement(self.cfg["corner"], root.winfo_screenwidth(), root.winfo_screenheight())
            root.geometry(f"{w}x{h}+{x}+{y}")
        root.configure(bg=bg)
        c = tk.Canvas(root, width=w, height=h, bg=bg, highlightthickness=0, bd=0)
        c.pack()
        self.canvas = c
        root.deiconify()
        if sys.platform.startswith("win"):
            make_click_through(root)

    def _tick(self) -> None:
        if self._stop.is_set():
            self.root.quit()
            return
        if self.state is not None:
            try:
                self.draw_full(self.state) if self.full else self.draw(self.state)
            except Exception:  # fail-safe: a bad state never ends the HUD thread, let alone Screen Control
                self.draw_errors += 1
        self.root.after(FULL_REFRESH_MS if self.full else REFRESH_MS, self._tick)

    def draw_full(self, s: dict) -> None:
        """Follow Minecraft's client area; hide while Minecraft is not the focused window."""
        rect = s.get("client")
        root, c = self.root, self.canvas
        if not rect or rect[2] < 64 or rect[3] < 64:
            if self._shown:
                root.withdraw()
                self._shown = False
            return
        if list(rect) != self._rect:
            self._rect = list(rect)
            root.geometry(f"{rect[2]}x{rect[3]}+{rect[0]}+{rect[1]}")
            try:
                c.config(width=rect[2], height=rect[3])
            except Exception:
                pass
        if not self._shown:
            root.deiconify()
            self._shown = True
        c.delete("all")
        for item in overlay_scene(s, rect[2], rect[3]):
            kind, args, opts = item[0], item[1:-1], item[-1]
            if kind == "text":
                c.create_text(args[0], args[1], text=args[2], **opts)
            elif kind == "rect":
                c.create_rectangle(*args, **opts)
            elif kind == "line":
                c.create_line(*args, **opts)
            elif kind == "oval":
                c.create_oval(*args, **opts)

    def draw(self, s: dict) -> None:
        c = self.canvas
        c.delete("all")
        w, h = SIZE
        c.create_oval(10, 10, 20, 20, fill=s["color"], outline="")
        c.create_text(28, 15, anchor="w", text=s["status"], fill=s["color"], font=("Segoe UI", 10, "bold"))
        c.create_text(w - 10, 15, anchor="e", text=s["lock"], fill=lock_color(s["lock"]), font=("Segoe UI", 9, "bold"))
        c.create_text(10, 33, anchor="w", text=f"{s['brain'][:24]}  Elo {s['elo']}", fill="#e5edf7", font=("Segoe UI", 9))
        c.create_rectangle(10, 45, w - 10, 50, fill="#1f2a3a", outline="")
        cd = float(s.get("cooldown", 0.0))
        c.create_rectangle(10, 45, 10 + (w - 20) * cd, 50, fill=GREEN if cd >= 0.9 else AMBER, outline="")


def make_click_through(root) -> bool:
    """Windows: clicks go through the pill to Minecraft, and it never takes the focus or shows in Alt+Tab."""
    try:
        import ctypes

        GWL_EXSTYLE = -20
        WS_EX_LAYERED, WS_EX_TRANSPARENT, WS_EX_TOOLWINDOW, WS_EX_NOACTIVATE = 0x80000, 0x20, 0x80, 0x08000000
        user32 = ctypes.windll.user32
        root.update_idletasks()
        hwnd = user32.GetParent(root.winfo_id()) or root.winfo_id()
        style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, style | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE)
        return True
    except Exception:
        return False


def make_overlay(settings: dict, env=None, platform: str | None = None, tk_module=None):
    """The Screen Control HUD, or a NullOverlay (turned off, headless, no tkinter, macOS). Never raises."""
    cfg = overlay_cfg(settings)
    null = NullOverlay()
    if not cfg["enabled"]:
        null.reason = "turned off (screen.overlay.enabled)"
        return null
    why = headless_reason(env, platform)
    if why:
        null.reason = why
        return null
    if tk_module is None:
        try:
            import tkinter  # noqa: F401
        except Exception:
            null.reason = "tkinter is not installed"
            return null
    if cfg["mode"] == "full" and not (platform or sys.platform).startswith("win"):
        cfg["mode"] = "pill"  # no colour-key transparency here: a full canvas would hide the game
    try:
        return ScreenOverlay(cfg, tk_module)
    except Exception as exc:  # noqa: BLE001 - the HUD is optional: Screen Control always goes on without it
        null.reason = f"overlay unavailable ({type(exc).__name__})"
        return null
