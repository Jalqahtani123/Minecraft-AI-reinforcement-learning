"""Always-on-top mini HUD for Screen Control: a small borderless, click-through pill in a corner of the screen, above Minecraft.

    ACTIVE (green) / PAUSED [F8] (amber)  |  brain name + Elo  |  LOCKED / SEARCHING  |  weapon cooldown bar

Settings `screen.overlay` {enabled (default true), corner top-right | top-left | bottom-right | bottom-left, opacity}. The pill
is a tkinter window on its own daemon thread (`overrideredirect`, `-topmost`); on Windows it is also made click-through and
kept out of the taskbar and Alt+Tab (WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE), so it never
takes the focus or a click from the game. It is a clean no-op (NullOverlay) when it is turned off, `MCRL_OVERLAY=off`, tkinter
is missing, there is no display (headless Linux, a cloud box, a test run) or on macOS (Tk must own the main thread there).
The HUD only shows what the play loop hands it (`update(overlay_state(...))`): it reads nothing and presses nothing.
"""
from __future__ import annotations

import os
import sys
import threading

CORNERS = ("top-right", "top-left", "bottom-right", "bottom-left")
DEFAULTS = {"enabled": True, "corner": "top-right", "opacity": 0.88}
GREEN, AMBER, CYAN, DIM, BG = "#34d399", "#fbbf24", "#38d6f0", "#9aa7b8", "#0b1220"
SIZE = (300, 58)  # px
MARGIN = 14
REFRESH_MS = 100  # 10 Hz is plenty for a status pill


def overlay_cfg(settings: dict) -> dict:
    cfg = {**DEFAULTS, **(((settings or {}).get("screen") or {}).get("overlay") or {})}
    if cfg["corner"] not in CORNERS:
        cfg["corner"] = DEFAULTS["corner"]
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
        "lock": "LOCKED" if found else "SEARCHING",
        "cooldown": round(min(1.0, max(0.0, since / cd_s)), 3),
    }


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

    def stop(self) -> None:
        pass


class ScreenOverlay:
    """The tkinter pill on its own thread. `update()` only stores the newest state; the Tk thread draws it every 100 ms."""

    enabled = True

    def __init__(self, cfg: dict, tk_module=None):
        self.cfg = cfg
        self.tk = tk_module
        self.state: dict | None = None
        self.reason = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.root = None

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._run, name="screen-overlay", daemon=True)
            self._thread.start()
        return self

    def update(self, state: dict) -> None:
        self.state = dict(state)

    def stop(self) -> None:
        self._stop.set()
        t = self._thread
        if t is not None and t is not threading.current_thread():
            t.join(timeout=2.0)

    # ---- the Tk thread ----------------------------------------------------------------------------
    def _run(self) -> None:
        try:
            self._build()
            self.root.after(REFRESH_MS, self._tick)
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
        w, h = SIZE
        x, y = placement(self.cfg["corner"], root.winfo_screenwidth(), root.winfo_screenheight())
        root.geometry(f"{w}x{h}+{x}+{y}")
        root.configure(bg=BG)
        c = tk.Canvas(root, width=w, height=h, bg=BG, highlightthickness=0, bd=0)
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
            self.draw(self.state)
        self.root.after(REFRESH_MS, self._tick)

    def draw(self, s: dict) -> None:
        c = self.canvas
        c.delete("all")
        w, h = SIZE
        c.create_oval(10, 10, 20, 20, fill=s["color"], outline="")
        c.create_text(28, 15, anchor="w", text=s["status"], fill=s["color"], font=("Segoe UI", 10, "bold"))
        c.create_text(w - 10, 15, anchor="e", text=s["lock"], fill=CYAN if s["lock"] == "LOCKED" else DIM, font=("Segoe UI", 9, "bold"))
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
    try:
        return ScreenOverlay(cfg, tk_module)
    except Exception as exc:  # noqa: BLE001 - the HUD is optional: Screen Control always goes on without it
        null.reason = f"overlay unavailable ({type(exc).__name__})"
        return null
