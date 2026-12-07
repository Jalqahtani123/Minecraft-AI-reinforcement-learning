"""Client-side vision for Screen Control: capture the Minecraft window, find the opponent, build the policy's observation.

No server, no observer bot, no PaperMC: everything comes from the pixels of your own Minecraft window.

  capture   mss grabs the focused Minecraft window's client area on a background thread (30-60 FPS).
  detect    OpenCV / NumPy find humanoid silhouettes (edges -> contours -> height : width, head / shoulder shape,
            skin / armour colour contrast) and an optional nameplate (a dark band with bright text above the head).
  measure   the box gives yaw / pitch offsets from the crosshair and the distance from the box height (a player is
            1.8 blocks tall); `Observer` turns those into the exact observation vector bot/obs.js builds.

This is a classical heuristic detector, not a trained network: it needs a reasonably clear view of the opponent and can
mistake other tall objects for one. When nothing plausible is on screen the status is "No target visible in crosshair view".
"""
from __future__ import annotations

import importlib.util
import math
import threading
import time
from dataclasses import dataclass

import numpy as np

PLAYER_HEIGHT = 1.8  # blocks (hitbox height)
IDEAL_ASPECT = 2.0  # silhouette height : width of a Steve model (16 px wide with arms, 32 px tall)
MIN_SCORE = 0.5
DEFAULT_VFOV = 70.0  # Minecraft's FOV option is the vertical field of view
HUD_BOTTOM_FRAC = 0.14  # hotbar / hearts are never a target
NO_TARGET = "No target visible in crosshair view"

# bot/obs.js OBS_FIELDS (a test compares this list with the JavaScript one)
OBS_FIELDS = [
    "yaw_err", "pitch_err", "d_yaw", "d_pitch", "t_v_forward", "t_v_right", "t_vy", "dist", "ray_on_hitbox",
    "hp", "self_vy", "on_ground", "cooldown", "self_speed", "sprinting", "hurt_recent", "fall_dist", "self_in_web",
    "t_hp", "t_on_ground", "t_hurt_recent", "t_blocking", "t_shield_cd", "t_in_web", "t_facing_me", "t_missed_recent",
    "weapon_axe", "blocking", "shield_cd", "has_shield", "wind_ready", "pearl_ready", "web_ready", "apple_ready",
    "heal_ready", "buff_ready", "bow_ready", "draw_progress", "busy",
    "allies_near", "enemies_near", "edge_dist", "t_edge_dist",
]
OBS_DIM = len(OBS_FIELDS)


class VisionError(RuntimeError):
    pass


def ensure_dependencies(install: bool = True) -> None:
    """opencv-python-headless and mss are imported lazily; if one is missing, pip-install it once (Screen Control startup)."""
    import importlib
    import subprocess
    import sys
    need = [(mod, pkg) for mod, pkg in (("cv2", "opencv-python-headless>=4.9"), ("mss", "mss>=9.0"))
            if importlib.util.find_spec(mod) is None]
    if not need:
        return
    pkgs = [pkg for _, pkg in need]
    if not install:
        raise VisionError(f"Screen Control needs {', '.join(pkgs)}: pip install {' '.join(pkgs)}")
    print(f"[screen] installing missing packages: {' '.join(pkgs)}", flush=True)
    r = subprocess.run([sys.executable, "-m", "pip", "install", *pkgs], capture_output=True, text=True)
    importlib.invalidate_caches()
    if r.returncode != 0 or any(importlib.util.find_spec(m) is None for m, _ in need):
        raise VisionError(f"Could not install {' '.join(pkgs)} automatically ({(r.stderr or r.stdout).strip()[-200:]}). Run: pip install {' '.join(pkgs)}")


def _cv2():
    try:
        import cv2
        return cv2
    except ImportError as exc:  # pragma: no cover - depends on the install
        raise VisionError("Screen Control needs OpenCV: run Setup / Repair (pip install opencv-python-headless mss)") from exc


@dataclass
class Detection:
    x0: float
    y0: float
    x1: float
    y1: float
    frame_w: int
    frame_h: int
    score: float
    nameplate: bool = False

    @property
    def w(self) -> float:
        return self.x1 - self.x0

    @property
    def h(self) -> float:
        return self.y1 - self.y0

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2


# ----------------------------------------------------------------------------------------------------- detection
def _nameplate_above(gray: np.ndarray, x0: int, y0: int, x1: int, y1: int) -> int | None:
    """Bottom row of a dark translucent band with bright text at the top of the box or just above it, else None.
    (Edges of the plate often join the silhouette, so the band is looked for inside the box's top third as well.)"""
    h, w = gray.shape
    bh = max(4, int((y1 - y0) * 0.22))
    top, bottom = max(0, y0 - int(bh * 2.2)), min(h, y0 + int((y1 - y0) * 0.35))
    pad = max(2, int((x1 - x0) * 0.6))
    left, right = max(0, x0 - pad), min(w, x1 + pad)
    if bottom - top < 3 or right - left < 6:
        return None
    strip = gray[top:bottom, left:right]
    bright = (strip > 225).mean(axis=1)
    dark = (strip < 80).mean(axis=1)
    rows = np.nonzero((bright > 0.04) & (bright < 0.6) & (dark > 0.25))[0]
    return int(top + rows.max()) if rows.size >= 2 else None


def detect_target(frame: np.ndarray, require_nameplate: bool = False, detect_width: int = 320) -> Detection | None:
    """Best humanoid silhouette in a BGR frame (H x W x 3, uint8), or None. Boxes are in the frame's own pixels."""
    cv2 = _cv2()
    fh, fw = frame.shape[:2]
    scale = min(1.0, detect_width / float(fw))
    small = cv2.resize(frame, (max(8, int(fw * scale)), max(8, int(fh * scale))), interpolation=cv2.INTER_AREA) if scale < 1.0 else frame
    h, w = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(small, (3, 3), 0)
    edges = cv2.Canny(blurred, 40, 120)  # all three colour channels: skin vs sky is nearly the same grey
    edges |= cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 40, 120)
    edges[int(h * (1 - HUD_BOTTOM_FRAC)):, :] = 0
    # long horizontal lines (horizon, terrain steps) would glue a figure to the landscape: remove them first
    long_h = cv2.morphologyEx(edges, cv2.MORPH_OPEN, np.ones((1, max(5, int(w * 0.22))), np.uint8))
    edges[cv2.dilate(long_h, np.ones((3, 1), np.uint8)) > 0] = 0
    k = max(3, int(h * 0.025) | 1)
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, np.ones((k, k), np.uint8))
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best, best_score = None, 0.0
    for c in contours:
        x, y, bw, bh = cv2.boundingRect(c)
        area = bw * bh / float(w * h)
        if bw < 5 or bh < 12 or area < 0.002 or area > 0.4 or (y <= 1 and y + bh >= h * (1 - HUD_BOTTOM_FRAC) - 1):
            continue
        aspect = bh / float(bw)
        if not 1.2 <= aspect <= 3.6:
            continue
        aspect_score = max(0.0, 1.0 - abs(aspect - IDEAL_ASPECT) / 1.6)
        patch = small[y:y + bh, x:x + bw]
        contrast = min(1.0, float(patch.reshape(-1, 3).std(axis=0).mean()) / 55.0)  # skin / shirt / armour colour contrast
        mask = np.zeros((h, w), np.uint8)
        cv2.drawContours(mask, [c], -1, 255, -1)
        rows = mask[y:y + bh, x:x + bw] > 0
        widths = rows.sum(axis=1).astype(np.float32)
        head = float(np.median(widths[: max(1, bh // 5)]))
        body = float(np.median(widths[bh // 3: 2 * bh // 3])) if bh >= 6 else 0.0
        shape = 1.0 if body > 0 and head <= 0.85 * body else 0.4  # a head narrower than the shoulders
        fill = float(rows.mean())
        fill_score = 1.0 if 0.35 <= fill <= 0.9 else 0.5
        centre = 1.0 - min(1.0, abs((x + bw / 2) - w / 2) / (w / 2)) * 0.5  # in front of the crosshair
        plate_row = _nameplate_above(gray, x, y, x + bw, y + bh)
        plate = plate_row is not None
        if require_nameplate and not plate:
            continue
        score = 0.30 * aspect_score + 0.25 * contrast + 0.2 * shape + 0.1 * fill_score + 0.15 * centre + (0.15 if plate else 0.0)
        if score > best_score:
            best, best_score = (x, y, bw, bh, plate, plate_row), score
    if best is None or best_score < MIN_SCORE:
        return None
    x, y, bw, bh, plate, plate_row = best
    if plate_row is not None and y <= plate_row < y + bh * 0.5:  # the nameplate is not part of the body
        bh -= plate_row + 1 - y
        y = plate_row + 1
    inv = 1.0 / scale
    return Detection(x * inv, y * inv, (x + bw) * inv, (y + bh) * inv, fw, fh, min(1.0, best_score), plate)


# ------------------------------------------------------------------------------------------------ measurements
def focal_px(frame_h: float, vfov_deg: float = DEFAULT_VFOV) -> float:
    return (frame_h / 2.0) / math.tan(math.radians(vfov_deg) / 2.0)


def measure(det: Detection, vfov_deg: float = DEFAULT_VFOV) -> dict:
    """Crosshair-relative angles (mineflayer convention: +yaw = target on the left, +pitch = target above) and distance."""
    f = focal_px(det.frame_h, vfov_deg)
    yaw_err = -math.atan2(det.cx - det.frame_w / 2.0, f)
    pitch_err = math.atan2(det.frame_h / 2.0 - det.cy, f)
    dist = PLAYER_HEIGHT * f / max(det.h, 1.0)
    on_target = det.x0 <= det.frame_w / 2.0 <= det.x1 and det.y0 <= det.frame_h / 2.0 <= det.y1
    return {"yaw_err": yaw_err, "pitch_err": pitch_err, "dist": dist, "ray_on_hitbox": on_target,
            "yaw_offset": _clamp((det.cx - det.frame_w / 2.0) / (det.frame_w / 2.0), -1, 1),  # -1 left edge .. 1 right edge
            "pitch_offset": _clamp((det.frame_h / 2.0 - det.cy) / (det.frame_h / 2.0), -1, 1)}  # -1 bottom .. 1 top


def _clamp(v, lo, hi):
    return min(hi, max(lo, v))


def build_obs(f: dict) -> list:
    """Python twin of buildObs() in bot/obs.js: identical order, scaling and clamping (missing keys -> 0)."""
    def v(k):
        x = f.get(k)
        return 0.0 if x is None else float(x)

    def b(k):
        return 1.0 if f.get(k) else 0.0

    pi = math.pi
    out = [
        _clamp(v("yaw_err") / pi, -1, 1), _clamp(v("pitch_err") / (pi / 2), -2, 2),
        _clamp(v("d_yaw") * 10, -3, 3), _clamp(v("d_pitch") * 10, -3, 3),
        _clamp(v("t_v_forward") * 3, -3, 3), _clamp(v("t_v_right") * 3, -3, 3), _clamp(v("t_vy") * 3, -3, 3),
        _clamp(v("dist") / 10, 0, 3), b("ray_on_hitbox"),
        _clamp(v("hp") / 20, 0, 1), _clamp(v("self_vy") * 3, -3, 3), b("on_ground"), _clamp(v("cooldown"), 0, 1),
        _clamp(v("self_speed") * 3, 0, 3), b("sprinting"), _clamp(v("hurt_recent"), 0, 1),
        _clamp(v("fall_dist") / 4, 0, 2), b("self_in_web"),
        _clamp(v("t_hp") / 20, 0, 1), b("t_on_ground"), _clamp(v("t_hurt_recent"), 0, 1), b("t_blocking"),
        _clamp(v("t_shield_cd"), 0, 1), b("t_in_web"), _clamp(v("t_facing_me"), -1, 1), _clamp(v("t_missed_recent"), 0, 1),
        b("weapon_axe"), b("blocking"), _clamp(v("shield_cd"), 0, 1), b("has_shield"), b("wind_ready"), b("pearl_ready"),
        b("web_ready"), b("apple_ready"), b("heal_ready"), b("buff_ready"), b("bow_ready"), _clamp(v("draw_progress"), 0, 1),
        b("busy"),
        _clamp(v("allies_near") / 10, 0, 1), _clamp(v("enemies_near") / 10, 0, 1),
        _clamp(v("edge_dist"), -1, 1), _clamp(v("t_edge_dist"), -1, 1),
    ]
    return [round(x * 10000) / 10000 for x in out]


class Observer:
    """Visual measurements -> the observation vector of the trained policy (same shape as in arenas)."""

    def __init__(self, obs_dim: int, vfov_deg: float = DEFAULT_VFOV):
        if obs_dim != OBS_DIM:
            raise VisionError(f"the policy expects {obs_dim} observation values but this build produces {OBS_DIM}")
        self.obs_dim, self.vfov = obs_dim, vfov_deg
        self.prev = None

    def reset(self) -> None:
        self.prev = None

    def features(self, det: Detection, now: float, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> dict:
        m = measure(det, self.vfov)
        feat = {**m, "hp": 20, "on_ground": True, "cooldown": 1, "t_hp": 20, "t_on_ground": True,
                "enemies_near": 1, "edge_dist": 1, "t_edge_dist": 1}
        if self.prev is not None:
            ticks = max((now - self.prev["t"]) * 20.0, 0.5)
            # our own camera turn is removed: d_yaw / d_pitch are the target's change in WORLD bearing, like in arenas
            d_yaw = (m["yaw_err"] - self.prev["yaw_err"] + own_turn_rad) / ticks
            d_pitch = (m["pitch_err"] - self.prev["pitch_err"] + own_pitch_rad) / ticks
            feat.update(d_yaw=d_yaw, d_pitch=d_pitch, t_v_forward=(m["dist"] - self.prev["dist"]) / ticks,
                        t_v_right=-d_yaw * m["dist"])
        self.prev = {**m, "t": now}
        return feat

    def observation(self, det: Detection | None, now: float, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> np.ndarray:
        if det is None:
            self.prev = None
            return np.zeros(self.obs_dim, dtype=np.float32)
        return np.asarray(build_obs(self.features(det, now, own_turn_rad, own_pitch_rad)), dtype=np.float32)


# ----------------------------------------------------------------------------------------------------- capture
class MssCapture:
    """Grabs the Minecraft window's client area on a background thread; `latest()` returns the newest BGR frame."""

    def __init__(self, backend, fps: float = 30.0, window_word: str = "minecraft"):
        self.backend = backend
        self.fps = max(30.0, min(60.0, float(fps)))
        self.window_word = window_word
        self._frame = None
        self._stamp = 0.0
        self._count = 0
        self._started = 0.0
        self._stop = threading.Event()
        self._thread = None
        self.error = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self.running:
            return
        self._stop.clear()
        self._count, self._started, self.error = 0, time.monotonic(), None
        self._thread = threading.Thread(target=self._run, name="screen-capture", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
        self._thread, self._frame = None, None

    def _run(self) -> None:
        try:
            import mss
        except ImportError:
            self.error = "Screen Control needs mss: run Setup / Repair (pip install mss opencv-python-headless)"
            return
        period = 1.0 / self.fps
        with mss.mss() as sct:  # mss objects belong to the thread that made them
            while not self._stop.is_set():
                t0 = time.monotonic()
                rect = self.backend.client_rect() if self.backend.foreground_title().lower().lstrip("*").startswith(self.window_word) else None
                if rect and rect[2] > 16 and rect[3] > 16:
                    try:
                        shot = sct.grab({"left": rect[0], "top": rect[1], "width": rect[2], "height": rect[3]})
                        self._frame = np.asarray(shot)[:, :, :3]  # BGRA -> BGR
                        self._stamp = time.monotonic()
                        self._count += 1
                    except Exception as exc:  # a minimised / protected window must not kill the thread
                        self.error = f"screen capture failed: {exc}"
                else:
                    self._frame = None  # Minecraft is not the focused window
                self._stop.wait(max(0.0, period - (time.monotonic() - t0)))

    def latest(self, max_age_s: float = 0.25):
        frame, stamp = self._frame, self._stamp
        return frame if frame is not None and time.monotonic() - stamp <= max_age_s else None

    def measured_fps(self) -> float:
        return self._count / max(time.monotonic() - self._started, 1e-3) if self._started else 0.0


class ListSource:
    """Test / dry-run frame source: returns the given frames in turn."""

    def __init__(self, frames):
        self.frames, self.i, self.running = list(frames), 0, False

    def start(self):
        self.running = True

    def stop(self):
        self.running = False

    def latest(self, max_age_s: float = 0.25):
        if not self.frames:
            return None
        f = self.frames[min(self.i, len(self.frames) - 1)]
        self.i += 1
        return f

    def measured_fps(self) -> float:
        return 0.0


class Pipeline:
    """Source -> detector -> observation, with a plain-language status for the dashboard."""

    def __init__(self, source, observer: Observer, require_nameplate: bool = False, detect_width: int = 320):
        self.source, self.observer = source, observer
        self.require_nameplate, self.detect_width = bool(require_nameplate), int(detect_width)
        self.status = "Waiting for the Minecraft window"
        self.detection = None

    def start(self):
        self.source.start()

    def stop(self):
        self.source.stop()
        self.observer.reset()

    def step(self, now: float | None = None, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0):
        """-> (observation vector, target visible?). Never raises for 'nothing on screen'."""
        now = time.monotonic() if now is None else now
        frame = self.source.latest()
        if frame is None:
            self.detection = None
            self.status = getattr(self.source, "error", None) or "No Minecraft frame - click into the Minecraft window"
        else:
            self.detection = detect_target(frame, self.require_nameplate, self.detect_width)
            self.status = NO_TARGET if self.detection is None else (
                f"Target locked ({measure(self.detection, self.observer.vfov)['dist']:.1f} blocks{', nameplate' if self.detection.nameplate else ''})")
        return self.observer.observation(self.detection, now, own_turn_rad, own_pitch_rad), self.detection is not None

    def info(self) -> dict:
        d = self.detection
        return {"status": self.status, "fps": round(self.source.measured_fps(), 1), "require_nameplate": self.require_nameplate,
                "box": None if d is None else [round(d.x0), round(d.y0), round(d.x1), round(d.y1), d.frame_w, d.frame_h]}
