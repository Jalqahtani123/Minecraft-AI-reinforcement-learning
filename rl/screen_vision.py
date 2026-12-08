"""Client-side vision for Screen Control: capture the Minecraft window, find the opponent, build the policy's observation.

No server, no observer bot, no PaperMC: everything comes from the pixels of your own Minecraft window.

  capture   dxcam (Windows Desktop Duplication, when installed) or mss grabs the focused Minecraft window's client area on a
            background thread at screen.fps = 30 / 60 / 120 / 144 / 240 FPS (default 120).
  detect    OpenCV / NumPy find humanoid silhouettes (edges -> contours -> height : width, head / shoulder shape,
            skin / armour colour contrast) and an optional nameplate (a dark band with bright text above the head).
  measure   the box gives yaw / pitch offsets from the crosshair and the distance from the box height (a player is
            1.8 blocks tall); every frame feeds a constant-velocity Kalman tracker (rl/screen_track.py) in the world frame,
            and at each 20 Hz policy step `Observer` turns the filtered estimate into all 43 fields of the observation
            vector bot/obs.js builds (own body state dead-reckoned from the keys we pressed, sprint FOV compensated).

This is a classical heuristic detector, not a trained network: it needs a reasonably clear view of the opponent and can
mistake other tall objects for one. When nothing plausible is on screen the status is "No target visible in crosshair view".
"""
from __future__ import annotations

import importlib.util
import math
import os
import re
import threading
import time
from dataclasses import dataclass

import numpy as np

from rl.screen_track import LOST_RESET_S, SelfState, TargetTracker, decay, effective_vfov, wrap_angle

PLAYER_HEIGHT = 1.8  # blocks (hitbox height)
IDEAL_ASPECT = 2.0  # silhouette height : width of a Steve model (16 px wide with arms, 32 px tall)
MIN_SCORE = 0.42  # a stationary player 2-10 blocks away must lock without motion or a nameplate
DEFAULT_VFOV = 70.0  # Minecraft's FOV option is the vertical field of view
HUD_BOTTOM_FRAC = 0.14  # hotbar / hearts are never a target
NO_TARGET = "No target visible in crosshair view"
FPS_CHOICES = (30, 60, 120, 144, 240)  # screen.fps (the dashboard Screen Control panel offers exactly these)
DEFAULT_FPS = 120
DEBUG_WANTED_S = 2.0  # JPEG previews are encoded only while /api/screen/debug.jpg was polled within this many seconds
EYE_HEIGHT = 1.62
TINT_FRACTION = 0.18  # share of strongly red pixels in the box: Minecraft's red hurt tint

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


def ensure_fast_capture(install: bool = True) -> bool:
    """Windows: dxcam (Desktop Duplication) for 120-240 FPS capture, pip-installed once; optional - mss is the fallback, so a
    failure here only prints a note. True when dxcam is available."""
    if os.name != "nt":
        return False
    if importlib.util.find_spec("dxcam") is not None:
        return True
    if not install:
        return False
    import subprocess
    import sys
    try:
        r = subprocess.run([sys.executable, "-m", "pip", "install", "dxcam>=0.0.5"], capture_output=True, text=True, timeout=180)
        importlib.invalidate_caches()
        ok = r.returncode == 0 and importlib.util.find_spec("dxcam") is not None
    except Exception:
        ok = False
    if not ok:
        print("[screen] dxcam could not be installed: capturing with mss (fine up to about 60-120 FPS)", flush=True)
    return ok


def normalize_fps(value) -> int:
    """screen.fps -> the nearest of 30 / 60 / 120 / 144 / 240 (anything unreadable -> 120)."""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return DEFAULT_FPS
    if not math.isfinite(v):
        return DEFAULT_FPS
    return min(FPS_CHOICES, key=lambda c: (abs(c - v), c))


# Windows that are NOT the game even though their title starts with "Minecraft".
REJECT_PREFIXES = ("minecraft launcher", "minecraft wiki", "minecraft dungeons", "minecraft legends", "minecraft: story mode",
                   "minecraft education", "minecraft: education", "minecraft forum", "minecraft server")
BROWSER_MARKERS = ("google chrome", "mozilla firefox", "firefox", "microsoft edge", "microsoft\u200b edge", " brave", "opera",
                   "vivaldi", "chromium", "safari", "youtube", "twitch", "discord", "explorer", "notepad", "visual studio")
_VERSION_RE = re.compile(r"^\d+(\.\d+)+")


def title_matches(title: str, word: str = "minecraft") -> bool:
    """True only for the game window: "Minecraft 1.21.11", "Minecraft* 1.21.11 - Singleplayer" (the asterisk Fabric / modded
    launches add), "Minecraft 1.21.11 - Multiplayer (3rd-party Server)" or a bare "Minecraft". Rejected: the launcher, browser
    tabs and other apps whose title merely starts with "Minecraft" (wiki pages, videos, Dungeons / Legends...). Case-insensitive;
    a leading '*' is ignored. A custom screen.window_title word only needs the prefix (browsers are still rejected)."""
    t = str(title or "").strip().lstrip("*").strip().lower()
    w = str(word or "minecraft").strip().lower()
    if not w or not t.startswith(w):
        return False
    if any(m in t for m in BROWSER_MARKERS) or any(t.startswith(p) for p in REJECT_PREFIXES):
        return False
    if w != "minecraft":
        return True
    rest = t[len(w):].lstrip("*").strip()
    return rest == "" or bool(_VERSION_RE.match(rest))


def enable_dpi_awareness(windll=None) -> str:
    """Make this process per-monitor DPI aware BEFORE any GetWindowRect / GetClientRect call, so window rectangles are in
    physical pixels (what mss captures) at 125 % - 200 % display scaling. -> 'shcore', 'user32' or 'none'."""
    if windll is None:
        import ctypes
        windll = getattr(ctypes, "windll", None)
        if windll is None:
            return "none"
    try:
        hr = windll.shcore.SetProcessDpiAwareness(2)  # PROCESS_PER_MONITOR_DPI_AWARE
        if hr in (0, 0x80070005, -2147024891):  # S_OK, or E_ACCESSDENIED = already set (manifest / earlier call)
            return "shcore"
    except Exception:
        pass
    try:
        windll.user32.SetProcessDPIAware()
        return "user32"
    except Exception:
        return "none"


def client_area(user32, hwnd, ct=None):
    """(left, top, width, height) of a window's client area in physical screen pixels, or None.
    GetWindowRect is read as well: a minimised / zero-size window and a client area that is not inside it are rejected."""
    if ct is None:
        import ctypes as ct
    from ctypes import wintypes
    if not hwnd:
        return None
    win, cli, pt = wintypes.RECT(), wintypes.RECT(), wintypes.POINT(0, 0)
    if not user32.GetWindowRect(hwnd, ct.byref(win)) or not user32.GetClientRect(hwnd, ct.byref(cli)) or not user32.ClientToScreen(hwnd, ct.byref(pt)):
        return None
    w, h = cli.right - cli.left, cli.bottom - cli.top
    if w <= 0 or h <= 0 or win.right - win.left <= 0 or win.left < -32000:  # minimised windows sit at -32000
        return None
    return (pt.x, pt.y, w, h)


def _cv2():
    try:
        import cv2
        return cv2
    except ImportError as exc:  # pragma: no cover - depends on the install
        raise VisionError("Screen Control needs OpenCV: run UPDATE_REPAIR.bat / ./update-repair.sh (pip install opencv-python-headless mss)") from exc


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


HAND_X, HAND_Y = 0.68, 0.58  # first-person hand / weapon lives in the bottom-right: never evidence
CENTRE_X0, CENTRE_X1 = 0.15, 0.85  # the central 70 % band: candidates outside it are ignored
MIN_H_FRAC, MAX_H_FRAC = 0.08, 0.75  # a player 2-10 blocks away is 13 % - 64 % of the frame height
ASPECT_MIN, ASPECT_MAX = 1.3, 3.8
# Static-block filter (screen.static_filter): glass towers, fence posts and pillars fill their box as a near-perfect rectangle
# with dead-straight sides (measured: fill >= 0.95, side wobble <= 0.06 of the width); a player never does (head, arms and legs
# step the outline: fill <= 0.8, wobble >= 0.074 from 2.5 to 12 blocks). A moving candidate is never filtered.
STATIC_FILL = 0.9
STATIC_SIDE_WOBBLE = 0.06
STATIC_MOTION = 0.05


def static_block_like(rows: np.ndarray, moving: float = 0.0) -> bool:
    """`rows` = a candidate's filled silhouette inside its bounding box (bool H x W). True for a static block structure."""
    if moving >= STATIC_MOTION or rows.size == 0:
        return False
    used = rows[rows.any(axis=1)]
    if used.shape[0] < 4:
        return False
    bw = rows.shape[1]
    left = used.argmax(axis=1)
    right = bw - 1 - used[:, ::-1].argmax(axis=1)
    wobble = max(float(left.std()), float(right.std())) / max(1.0, float(bw))
    return float(rows.mean()) >= STATIC_FILL and wobble <= STATIC_SIDE_WOBBLE


# Ego-motion (Roam / Hunter wall-stall check): the ground band in front of the feet, left of the hand overlay.
EGO_ROWS = (0.55, 0.82)
EGO_COLS = (0.15, 0.65)
EGO_WIDTH = 96
EGO_MIN_TEXTURE = 3.0  # a plain floor shows nothing either way: no verdict


def ego_motion(prev: np.ndarray | None, cur: np.ndarray | None, yaw_turn_rad: float = 0.0, vfov_deg: float = DEFAULT_VFOV):
    """How much the ground band changed between two frames once our own camera turn is removed (mean grey-level difference),
    or None when it cannot tell (no previous frame, different sizes, a texture-less floor). Running forward makes the ground
    flow; pushing into a wall leaves it still."""
    cv2 = _cv2()
    prev, cur = as_bgr(prev), as_bgr(cur)
    if prev is None or cur is None or prev.shape != cur.shape:
        return None
    fh, fw = cur.shape[:2]
    r0, r1 = int(fh * EGO_ROWS[0]), int(fh * EGO_ROWS[1])
    c0, c1 = int(fw * EGO_COLS[0]), int(fw * EGO_COLS[1])
    if r1 - r0 < 4 or c1 - c0 < 8:
        return None
    scale = EGO_WIDTH / float(c1 - c0)
    size = (EGO_WIDTH, max(4, int((r1 - r0) * scale)))

    def band(f):
        g = cv2.cvtColor(np.ascontiguousarray(f[r0:r1, c0:c1]), cv2.COLOR_BGR2GRAY)
        return cv2.resize(g, size, interpolation=cv2.INTER_AREA).astype(np.int16)

    a, b = band(prev), band(cur)
    if float(b.std()) < EGO_MIN_TEXTURE:
        return None
    # turning left (+yaw) moves the scene right: cur[x] shows what prev had at x - shift
    shift = focal_px(fh, vfov_deg) * math.tan(float(yaw_turn_rad or 0.0)) * scale
    best = None
    for s in {int(round(shift)) - 1, int(round(shift)), int(round(shift)) + 1}:
        if abs(s) >= size[0] - 8:
            continue
        if s >= 0:
            d = np.abs(b[:, s:] - a[:, : size[0] - s])
        else:
            d = np.abs(b[:, : size[0] + s] - a[:, -s:])
        v = float(d.mean())
        best = v if best is None else min(best, v)
    return None if best is None else round(best, 2)


def _evidence(small: np.ndarray, prev_small: np.ndarray | None):
    """Per-pixel cues (uint8 0/255 masks, all at the detection resolution) that a humanoid may be here."""
    cv2 = _cv2()
    h, w = small.shape[:2]
    blurred = cv2.GaussianBlur(small, (3, 3), 0)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    strong = cv2.Canny(blurred, 40, 120) | cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), 40, 120)
    # long horizontal lines (horizon, terrain steps) would glue a figure to the landscape: remove them first
    long_h = cv2.morphologyEx(strong, cv2.MORPH_OPEN, np.ones((1, max(5, int(w * 0.22))), np.uint8))
    strong[cv2.dilate(long_h, np.ones((3, 1), np.uint8)) > 0] = 0
    # weak vertical gradients in the centre 60 %: a green shirt on green grass still has a faint left / right edge
    gx = np.abs(cv2.Sobel(blurred, cv2.CV_16S, 1, 0, ksize=3)).max(axis=2)
    weak = np.zeros((h, w), np.uint8)
    c0, c1 = int(w * CENTRE_X0), int(w * CENTRE_X1)
    weak[:, c0:c1] = (gx[:, c0:c1] > 28) * 255
    # skin / face colour patches (Steve / Alex skin tones; grass, sky, stone and water are far outside this hue range)
    hsv = cv2.cvtColor(blurred, cv2.COLOR_BGR2HSV)
    skin = cv2.inRange(hsv, (0, 40, 110), (25, 190, 255))
    skin = cv2.morphologyEx(skin, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    # frame-to-frame foreground motion (ignored when most of the picture moves = we turned the camera)
    motion = np.zeros((h, w), np.uint8)
    if prev_small is not None and prev_small.shape == small.shape:
        diff = cv2.absdiff(gray, cv2.cvtColor(prev_small, cv2.COLOR_BGR2GRAY))
        m = (diff > 22).astype(np.uint8) * 255
        if 0.002 < float((m > 0).mean()) < 0.3:
            motion = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    # not grass / foliage, not sky / cloud: skin, hair, armour, contrasting clothing and trousers stand out in hue / saturation
    grass = cv2.inRange(hsv, (25, 45, 25), (92, 255, 255))
    sky = cv2.inRange(hsv, (92, 25, 110), (135, 255, 255)) | cv2.inRange(hsv, (0, 0, 190), (180, 28, 255))
    fg = cv2.bitwise_not(cv2.bitwise_or(grass, sky))
    fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    # horizon row: the last row (from the top) that is still mostly sky, with ground below it
    sky_rows = (sky > 0).mean(axis=1)
    horizon = None
    sky_idx = np.nonzero(sky_rows > 0.5)[0]
    if sky_idx.size and sky_idx.max() < h * 0.85:
        horizon = int(sky_idx.max())
    hud = int(h * (1 - HUD_BOTTOM_FRAC))
    for m in (strong, weak, skin, motion, fg):
        m[hud:, :] = 0
        m[int(h * HAND_Y):, int(w * HAND_X):] = 0  # own hand / weapon overlay
    return {"strong": strong, "weak": weak, "skin": skin, "motion": motion, "fg": fg, "horizon": horizon, "gray": gray}


def as_bgr(frame) -> np.ndarray | None:
    """Any frame a capture / test may hand over -> contiguous H x W x 3 uint8 BGR, or None when there is nothing usable
    (empty / minimised window, wrong rank). Grey becomes BGR, BGRA loses its alpha, floats are clipped to 0-255."""
    if frame is None:
        return None
    f = np.asarray(frame)
    if f.ndim == 3 and f.shape[2] == 1:
        f = f[:, :, 0]
    if f.ndim not in (2, 3) or f.shape[0] < 1 or f.shape[1] < 1:
        return None
    if f.dtype != np.uint8:
        f = np.clip(np.nan_to_num(f.astype(np.float64)), 0, 255).astype(np.uint8)
    if f.ndim == 2:
        f = np.repeat(f[:, :, None], 3, axis=2)
    elif f.shape[2] >= 4:
        f = f[:, :, :3]
    elif f.shape[2] != 3:
        return None
    return np.ascontiguousarray(f)


# The last frame's detection-size copy: the next call gets that frame back as `prev_frame`, so it is not shrunk twice (the
# INTER_AREA resize is the most expensive step at 120+ FPS). Reused only for the very same array with the same pixels.
_LAST_SMALL: dict = {"src": None, "key": None, "small": None}


def _fingerprint(f: np.ndarray) -> bytes:
    return f[:: max(1, f.shape[0] // 7), :: max(1, f.shape[1] // 11)].tobytes()


def detect_target(frame: np.ndarray, require_nameplate: bool = False, detect_width: int = 320,
                  prev_frame: np.ndarray | None = None, static_filter: bool = True, stats: dict | None = None) -> Detection | None:
    """Best humanoid silhouette in a BGR frame (H x W x 3, uint8), or None. Boxes are in the frame's own pixels.
    Cues: strong edges, weak vertical gradients, skin colour and motion against `prev_frame` (any subset may be missing).
    `static_filter` drops still block structures (glass towers, fences, pillars: static_block_like); `stats["static"]` counts them."""
    cv2 = _cv2()
    frame_in, prev_in = frame, prev_frame
    frame, prev_frame = as_bgr(frame), as_bgr(prev_frame)
    if frame is None:
        return None
    fh, fw = frame.shape[:2]
    scale = min(1.0, detect_width / float(fw))

    def shrink(f):
        return cv2.resize(f, (max(8, int(fw * scale)), max(8, int(fh * scale))), interpolation=cv2.INTER_AREA) if scale < 1.0 else f

    small = shrink(frame)
    h, w = small.shape[:2]
    prev_small = None
    if prev_frame is not None:
        c = _LAST_SMALL
        if c["src"] is prev_in and c["key"] == (prev_frame.shape, scale, _fingerprint(prev_frame)):
            prev_small = c["small"]
        else:
            prev_small = shrink(prev_frame)
    _LAST_SMALL.update(src=frame_in, key=(frame.shape, scale, _fingerprint(frame)), small=small)
    ev = _evidence(small, prev_small)
    gray = ev["gray"]
    combined = ev["strong"] | ev["weak"] | ev["skin"] | ev["motion"] | ev["fg"]
    k = max(3, int(h * 0.025) | 1)
    closed = cv2.morphologyEx(combined, cv2.MORPH_CLOSE, np.ones((k, k), np.uint8))
    closed = cv2.morphologyEx(closed, cv2.MORPH_CLOSE, np.ones((k * 3, max(3, k - 2)), np.uint8))  # bridge vertical gaps (flat shirt)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    best, best_score = None, 0.0
    for c in contours:
        x, y, bw, bh = cv2.boundingRect(c)
        area = bw * bh / float(w * h)
        if bw < 5 or bh < 12 or area < 0.002 or (y <= 1 and y + bh >= h * (1 - HUD_BOTTOM_FRAC) - 1):
            continue
        if not MIN_H_FRAC <= bh / float(h) <= MAX_H_FRAC or not CENTRE_X0 * w <= x + bw / 2.0 <= CENTRE_X1 * w:
            continue
        aspect = bh / float(bw)
        if not ASPECT_MIN <= aspect <= ASPECT_MAX:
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
        if static_filter and fill >= STATIC_FILL and static_block_like(rows, float((ev["motion"][y:y + bh, x:x + bw] > 0).mean())):
            if stats is not None:
                stats["static"] = stats.get("static", 0) + 1
            continue
        fill_score = 1.0 if 0.35 <= fill <= 0.9 else 0.5
        centre = 1.0 - min(1.0, abs((x + bw / 2) - w / 2) / (w / 2)) * 0.5  # in front of the crosshair
        plate_row = _nameplate_above(gray, x, y, x + bw, y + bh)
        plate = plate_row is not None
        if require_nameplate and not plate:
            continue
        box = (slice(y, y + bh), slice(x, x + bw))
        skin_top = float((ev["skin"][y:y + int(bh * 0.45), x:x + bw] > 0).mean())  # face / hair / arms colour in the upper body
        skin_any = float((ev["skin"][box] > 0).mean())
        moving = float((ev["motion"][box] > 0).mean())
        vert = float((ev["weak"][box] > 0).mean())
        crosses = ev["horizon"] is not None and y < ev["horizon"] < y + bh  # a tall blob standing across the grass / sky line
        cue = (0.10 if crosses else 0.0) + (0.12 if skin_top >= 0.03 or skin_any >= 0.04 else 0.0) + (0.10 if moving >= 0.05 else 0.0) + (0.06 if vert >= 0.04 else 0.0)
        score = 0.30 * aspect_score + 0.25 * contrast + 0.2 * shape + 0.1 * fill_score + 0.15 * centre + (0.15 if plate else 0.0) + cue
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


# ----------------------------------------------------------------------------------------------------- HUD parser
def gui_scale_for(width: int, height: int, setting: int = 0) -> int:
    """Minecraft's GUI scale: options.txt guiScale, or for Auto (0) the largest scale that keeps 320 x 240 scaled pixels."""
    auto = max(1, min(int(width) // 320, int(height) // 240))
    return auto if not setting else max(1, min(int(setting), auto))


def parse_hearts(frame: np.ndarray, gui_scale: int = 0):
    """Own health 0-20 read from the vanilla hearts row above the hotbar (red pixels per half heart), or None when no heart is
    visible (HUD hidden with F1, a menu, creative / spectator). frame: BGR, the Minecraft client area."""
    if frame is None or frame.ndim != 3 or frame.shape[0] < 60 or frame.shape[1] < 200:
        return None
    h, w = frame.shape[:2]
    s = gui_scale_for(w, h, gui_scale)
    left = (w // s) // 2 - 91  # scaled pixels: hearts start at the hotbar's left edge, 39 px above the bottom
    top = h // s - 39
    if top < 0 or left < 0:
        return None
    hp = 0
    seen = 0
    for i in range(10):
        x0, y0 = (left + 8 * i) * s, top * s
        cell = frame[y0 + s:y0 + 8 * s, x0 + s:x0 + 8 * s]  # inside the 9 x 9 heart, without the outline
        if cell.size == 0:
            return None
        b, g, r = cell[..., 0].astype(np.int16), cell[..., 1].astype(np.int16), cell[..., 2].astype(np.int16)
        red = (r > 150) & (g < 100) & (b < 100)
        half = cell.shape[1] // 2
        for part in (red[:, :half], red[:, half:]):
            if part.mean() > 0.25:
                hp += 1
                seen += 1
    return hp if seen else None


class Observer:
    """Visual measurements -> the observation vector of the trained policy (same 43 fields as in arenas).

    Every detection updates the world-frame tracker (bearing = crosshair offset + the camera turn we sent so far); each policy
    step reads the filtered estimate at that instant. All 43 fields are filled: target geometry and motion from the tracker,
    own health / hurt from the HUD hearts, the target's hurt / health from our landed hits and its red hurt tint, own body
    state and items from SelfState (shared with the ScreenController), neutral values for what a screen cannot show (webs,
    the ring edge, the opponent's shield cooldown)."""

    def __init__(self, obs_dim: int, vfov_deg: float = DEFAULT_VFOV, tracking: str = "kalman", kit: str = "sword",
                 fov_effect: float = 1.0, hit_damage: float = 4.0, lock_hysteresis_s: float = LOST_RESET_S):
        if obs_dim != OBS_DIM:
            raise VisionError(f"the policy expects {obs_dim} observation values but this build produces {OBS_DIM}")
        self.obs_dim, self.base_vfov, self.vfov = obs_dim, float(vfov_deg), float(vfov_deg)
        self.fov_effect, self.hit_damage = float(fov_effect), float(hit_damage)
        self.tracker = TargetTracker(tracking, lock_hysteresis_s)  # screen.lock_hysteresis_ms: a lost target stays locked 350 ms
        self.me = SelfState(kit)  # the ScreenController shares this object and updates it from the keys it presses
        self.world_yaw = self.world_pitch = 0.0  # camera turn sent so far (radians; +yaw = left, +pitch = up)
        self.prev = None
        self.own_hp = None  # from the HUD hearts (parse_hearts); None = unknown, the observation then says full health
        self._hp_seen = None
        self.hurt_at = None
        self.t_hit_at = None
        self.t_hp = 20.0
        self._t_hp_at = None
        self._tint = False
        self.last_det = None
        self.last_det_t = None

    def reset(self) -> None:
        self.prev = None
        self.tracker.reset()
        self.last_det = self.last_det_t = None
        self.t_hp, self._tint = 20.0, False

    # ---- inputs ------------------------------------------------------------------------------------------
    def turn(self, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> None:
        self.world_yaw += float(own_turn_rad or 0.0)
        self.world_pitch += float(own_pitch_rad or 0.0)

    def set_hud_hp(self, hp, now: float) -> None:
        if hp is not None and self._hp_seen is not None and hp < self._hp_seen:
            self.hurt_at = now
        self.own_hp = hp
        if hp is not None:
            self._hp_seen = hp

    def register_hit(self, now: float, charge: float = 1.0) -> None:
        """Our attack went out with the crosshair on the target: it was (most likely) hit."""
        self.t_hit_at = now
        self.t_hp = max(1.0, self.t_hp - self.hit_damage * max(0.2, min(1.0, float(charge))) ** 2)

    def note_tint(self, tinted: bool, now: float) -> None:
        if tinted and not self._tint and (self.t_hit_at is None or now - self.t_hit_at > 0.3):
            self.t_hit_at = now  # hurt by something else (a crit landing late, a projectile...)
        self._tint = bool(tinted)

    def update_fov(self) -> None:
        """Sprinting widens the FOV: ease toward the sprint FOV like the game does (a few frames)."""
        want = effective_vfov(self.base_vfov, self.me.sprinting, self.fov_effect)
        self.vfov += 0.5 * (want - self.vfov)

    def measure_frame(self, det, t: float) -> None:
        if det is None:
            return
        m = measure(det, self.vfov)
        f = focal_px(det.frame_h, self.vfov)
        feet_pitch = math.atan2(det.frame_h / 2.0 - det.y1, f) + self.world_pitch
        self.tracker.update({"bearing": m["yaw_err"] + self.world_yaw, "elev": m["pitch_err"] + self.world_pitch,
                             "dist": m["dist"], "feet": m["dist"] * math.tan(max(-1.4, min(1.4, feet_pitch)))}, t)
        self.last_det, self.last_det_t = det, t

    # ---- outputs -----------------------------------------------------------------------------------------
    def visible(self, now: float) -> bool:
        return self.last_det is not None and not self.tracker.lost(now)

    def on_crosshair(self, now: float) -> bool:
        """The crosshair (frame centre) is inside the newest box: an attack now hits."""
        d = self.last_det
        return self.visible(now) and d.x0 <= d.frame_w / 2.0 <= d.x1 and d.y0 <= d.frame_h / 2.0 <= d.y1

    def full_features(self, now: float) -> dict:
        """All 43 OBS_FIELDS (the policy step reads this at 20 Hz)."""
        est = self.tracker.estimate(now)
        det = self.last_det
        tick = 0.05
        b, vb = est.get("bearing", (self.world_yaw, 0.0))
        e, ve = est.get("elev", (self.world_pitch, 0.0))
        d, vd = est.get("dist", (3.0, 0.0))
        _fh, vf = est.get("feet", (-EYE_HEIGHT, 0.0))
        d = max(0.3, d)
        yaw_err, pitch_err = wrap_angle(b - self.world_yaw), e - self.world_pitch
        on = False
        if det is not None:
            f = focal_px(det.frame_h, self.vfov)
            on = abs(yaw_err) <= math.atan2(det.w / 2.0, f) and abs(pitch_err) <= math.atan2(det.h / 2.0, f)
        if self._t_hp_at is not None:
            self.t_hp = min(20.0, self.t_hp + 0.25 * max(0.0, now - self._t_hp_at))  # natural regeneration
        self._t_hp_at = now
        d_yaw, d_pitch, t_vf, t_vy = vb * tick, ve * tick, vd * tick, vf * tick
        feat = {
            "yaw_err": yaw_err, "pitch_err": pitch_err, "d_yaw": d_yaw, "d_pitch": d_pitch,
            "t_v_forward": t_vf, "t_v_right": -d_yaw * d, "t_vy": t_vy, "dist": d, "ray_on_hitbox": on,
            "hp": 20 if self.own_hp is None else self.own_hp, "cooldown": 1.0,
            "hurt_recent": decay(None if self.hurt_at is None else now - self.hurt_at),
            "t_hp": round(self.t_hp, 2), "t_on_ground": abs(t_vy) < 0.04, "t_blocking": False, "t_shield_cd": 0.0,
            "t_hurt_recent": max(decay(None if self.t_hit_at is None else now - self.t_hit_at), 1.0 if self._tint else 0.0),
            "t_in_web": False, "t_facing_me": max(-1.0, min(1.0, 0.6 - t_vf * 8.0)), "t_missed_recent": 0.0,
            "allies_near": 0, "enemies_near": 1, "edge_dist": 1.0, "t_edge_dist": 1.0,
        }
        feat.update(self.me.fields(now))
        return feat

    def features(self, det: Detection, now: float, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> dict:
        """One frame + one policy step (tests and the simple path): turn, measure, read all 43 fields."""
        self.turn(own_turn_rad, own_pitch_rad)
        self.measure_frame(det, now)
        return self.full_features(now)

    def observation(self, det: Detection | None, now: float, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> np.ndarray:
        if det is None:
            self.turn(own_turn_rad, own_pitch_rad)
            self.reset()
            return np.zeros(self.obs_dim, dtype=np.float32)
        return np.asarray(build_obs(self.features(det, now, own_turn_rad, own_pitch_rad)), dtype=np.float32)


def hurt_tint(frame: np.ndarray, det: Detection | None) -> bool:
    """Minecraft tints a damaged player red for half a second: a large share of strongly red pixels inside the box."""
    if det is None or frame is None or frame.ndim != 3:
        return False
    x0, y0, x1, y1 = (int(round(v)) for v in (det.x0, det.y0, det.x1, det.y1))
    box = frame[max(0, y0):max(0, y1), max(0, x0):max(0, x1)]
    if box.size == 0:
        return False
    b, g, r = box[..., 0].astype(np.int16), box[..., 1].astype(np.int16), box[..., 2].astype(np.int16)
    return float(((r > 140) & (g < 80) & (b < 80)).mean()) > TINT_FRACTION


# ----------------------------------------------------------------------------------------------------- capture
class MssCapture:
    """Grabs the Minecraft window's client area on a background thread; `latest()` returns the newest BGR frame.
    screen.fps 30 / 60 / 120 / 144 / 240 (the loop sleeps for the rest of each frame period)."""

    backend_name = "mss"

    def __init__(self, backend, fps: float = DEFAULT_FPS, window_word: str = "minecraft"):
        self.backend = backend
        self.fps = normalize_fps(fps)
        self.window_word = window_word
        self._frame = None
        self._stamp = 0.0
        self._count = 0
        self._started = 0.0
        self.rect = None  # (left, top, width, height) of Minecraft's client area, None while it is not focused (HUD overlay)
        self.grab_ms = None  # moving average of one window grab (the dashboard shows it; the goal is < 16 ms)
        self._stop = threading.Event()
        self._thread = None
        self.error = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    @property
    def seq(self) -> int:
        """Frames captured so far: a new value means a new frame."""
        return self._count

    def set_fps(self, fps) -> int:
        """Live change from the dashboard (the next frame period uses it)."""
        self.fps = normalize_fps(fps)
        self._count, self._started = 0, time.monotonic()
        return self.fps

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

    def _grabber(self):
        """A context manager yielding grab(rect) -> BGR ndarray or None (no new frame)."""
        import contextlib

        @contextlib.contextmanager
        def ctx():
            import mss

            with mss.mss() as sct:  # mss objects belong to the thread that made them
                yield lambda r: np.asarray(sct.grab({"left": r[0], "top": r[1], "width": r[2], "height": r[3]}))[:, :, :3]
        return ctx()

    def _run(self) -> None:
        try:
            grabber = self._grabber()
            grab = grabber.__enter__()
        except ImportError:
            self.error = "Screen Control needs mss: run UPDATE_REPAIR.bat / ./update-repair.sh (pip install mss opencv-python-headless)"
            return
        except Exception as exc:
            self.error = f"screen capture could not start: {exc}"
            return
        enable_dpi_awareness()
        try:
            while not self._stop.is_set():
                t0 = time.monotonic()
                period = 1.0 / self.fps
                rect = self.backend.client_rect() if title_matches(self.backend.foreground_title(), self.window_word) else None
                self.rect = tuple(rect) if rect and rect[2] > 16 and rect[3] > 16 else None
                if self.rect:
                    try:
                        g0 = time.perf_counter()
                        frame = grab(rect)
                        if frame is not None:  # dxcam: None = the screen did not change since the last grab
                            self._frame = frame
                            ms = (time.perf_counter() - g0) * 1000.0
                            self.grab_ms = ms if self.grab_ms is None else 0.9 * self.grab_ms + 0.1 * ms
                            self._stamp = time.monotonic()
                            self._count += 1
                    except Exception as exc:  # a minimised / protected window must not kill the thread
                        self.error = f"screen capture failed: {exc}"
                else:
                    self._frame = None  # Minecraft is not the focused window
                self._stop.wait(max(0.0, period - (time.monotonic() - t0)))
        finally:
            try:
                grabber.__exit__(None, None, None)
            except Exception:
                pass

    def latest(self, max_age_s: float = 0.25):
        frame, stamp = self._frame, self._stamp
        return frame if frame is not None and time.monotonic() - stamp <= max_age_s else None

    def stamp(self) -> float:
        return self._stamp

    def measured_fps(self) -> float:
        return self._count / max(time.monotonic() - self._started, 1e-3) if self._started else 0.0


class DxcamCapture(MssCapture):
    """Windows Desktop Duplication through dxcam (much cheaper than GDI at 120-240 FPS); any dxcam failure falls back to mss
    for the rest of the session."""

    backend_name = "dxcam"

    def _grabber(self):
        import contextlib

        outer = self

        @contextlib.contextmanager
        def ctx():
            import dxcam

            cam = dxcam.create(output_color="BGR")
            fallback = {"mss": None}
            try:
                def grab(r):
                    if fallback["mss"] is None:
                        try:
                            return cam.grab(region=(r[0], r[1], r[0] + r[2], r[1] + r[3]))
                        except Exception as exc:  # e.g. the window spans two monitors
                            import mss

                            outer.backend_name = f"mss (dxcam: {str(exc)[:60]})"
                            fallback["mss"] = mss.mss()
                    m = fallback["mss"]
                    return np.asarray(m.grab({"left": r[0], "top": r[1], "width": r[2], "height": r[3]}))[:, :, :3]
                yield grab
            finally:
                try:
                    del cam
                except Exception:
                    pass
        return ctx()


def make_capture(backend, fps=DEFAULT_FPS, window_word: str = "minecraft", prefer: str = "auto"):
    """dxcam on Windows when it is installed (screen.capture auto / dxcam), mss everywhere else."""
    prefer = str(prefer or "auto").lower()
    if os.name == "nt" and prefer in ("auto", "dxcam") and importlib.util.find_spec("dxcam") is not None:
        return DxcamCapture(backend, fps, window_word)
    return MssCapture(backend, fps, window_word)


class ListSource:
    """Test / dry-run frame source: returns the given frames in turn."""

    backend_name = "list"
    fps = DEFAULT_FPS
    rect = None

    def __init__(self, frames):
        self.frames, self.i, self.running = list(frames), 0, False

    @property
    def seq(self):
        return None  # every latest() call is a new frame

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


def render_debug(frame: np.ndarray, det: Detection | None, status: str = "", width: int = 480, quality: int = 70) -> bytes:
    """JPEG of exactly what the detector sees (the DPI-cropped Minecraft client area) with the centre crosshair, the target box
    and the confidence drawn on it - the dashboard's live preview."""
    cv2 = _cv2()
    fh, fw = frame.shape[:2]
    k = min(1.0, width / float(fw))
    img = cv2.resize(frame, (max(8, round(fw * k)), max(8, round(fh * k))), interpolation=cv2.INTER_AREA) if k < 1.0 else frame.copy()
    h, w = img.shape[:2]
    cv2.line(img, (w // 2 - 10, h // 2), (w // 2 + 10, h // 2), (255, 255, 255), 1)  # crosshair
    cv2.line(img, (w // 2, h // 2 - 10), (w // 2, h // 2 + 10), (255, 255, 255), 1)
    cv2.rectangle(img, (int(w * CENTRE_X0), 0), (int(w * CENTRE_X1), h - 1), (90, 90, 90), 1)  # search band
    cv2.rectangle(img, (int(w * HAND_X), int(h * HAND_Y)), (w - 1, h - 1), (60, 60, 160), 1)  # masked hand / item region
    if det is not None:
        x0, y0, x1, y1 = (int(v * k) for v in (det.x0, det.y0, det.x1, det.y1))
        cv2.rectangle(img, (x0, y0), (x1, y1), (0, 255, 0), 2)
        cv2.putText(img, f"{det.score:.0%}", (x0, max(12, y0 - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 0), 1, cv2.LINE_AA)
    cv2.putText(img, (status or NO_TARGET)[:60], (4, h - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 255, 255) if det else (0, 200, 255), 1, cv2.LINE_AA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), int(quality)])
    if not ok:
        raise VisionError("could not encode the debug preview")
    return buf.tobytes()


class Pipeline:
    """Source -> detector -> tracker -> observation, with a plain-language status for the dashboard.

    `subtick()` runs between policy steps: every new captured frame (up to screen.fps) updates the tracker. `step()` is the 20 Hz
    policy step: it processes the newest frame if no sub-tick did, then reads the tracker at that instant."""

    def __init__(self, source, observer: Observer, require_nameplate: bool = False, detect_width: int = 320, gui_scale: int = 0,
                 static_filter: bool = True):
        self.source, self.observer = source, observer
        self.gui_scale = int(gui_scale or 0)
        self.static_filter = bool(static_filter)  # screen.static_filter: ignore glass towers / fences / pillars
        self.stats = {"static": 0}  # candidates the static-block filter dropped
        self.track_ego = False  # set by the ScreenController while the Roam / Hunter search runs (wall-stall check)
        self.ego_motion = None  # ground-band change of the newest frame, own turn removed (None = no verdict)
        self._turn_acc = 0.0  # camera yaw turned since the last processed frame (radians)
        self.detected_at = None  # time.perf_counter() when the newest detection came out of the detector
        self.step_ms = None  # detector + HUD parser time per frame
        self.require_nameplate, self.detect_width = bool(require_nameplate), int(detect_width)
        self.status = "Waiting for the Minecraft window"
        self.detection = None
        self._prev = None  # previous frame (motion cue)
        self.last_frame = None  # newest frame the detector looked at (debug preview)
        self._debug_at = 0.0
        self.debug_until = 0.0  # the dashboard polled /api/screen/debug.jpg: previews are encoded until then
        self._seq_seen = None
        self.frames_processed = 0

    def start(self):
        self.source.start()

    def stop(self):
        self.source.stop()
        self.observer.reset()

    def want_debug(self, now: float | None = None, seconds: float = DEBUG_WANTED_S) -> None:
        now = time.monotonic() if now is None else now
        self.debug_until = max(self.debug_until, now + seconds)

    def _new_frame(self):
        """(frame, is_new): a frame the detector has not looked at yet, or (None, False)."""
        frame = self.source.latest()
        seq = getattr(self.source, "seq", None)
        if frame is None:
            return None, False
        if seq is not None and seq == self._seq_seen:
            return frame, False
        self._seq_seen = seq
        return frame, True

    def _process(self, frame, now: float) -> bool:
        """Detect on one frame and feed the tracker. False when the frame was unusable."""
        try:
            t0 = time.perf_counter()
            frame = as_bgr(frame)
            if frame is None:
                raise VisionError("empty Minecraft frame (is the window minimised?)")
            self.observer.set_hud_hp(parse_hearts(frame, self.gui_scale), now)
            self.detection = detect_target(frame, self.require_nameplate, self.detect_width, self._prev, self.static_filter, self.stats)
            if self.detection is not None:
                self.detected_at = time.perf_counter()
            self.ego_motion = ego_motion(self._prev, frame, self._turn_acc, self.observer.vfov) if self.track_ego else None
            self._turn_acc = 0.0
            self.observer.note_tint(hurt_tint(frame, self.detection), now)
            self.observer.measure_frame(self.detection, now)
            ms = (time.perf_counter() - t0) * 1000.0
            self.step_ms = ms if self.step_ms is None else 0.9 * self.step_ms + 0.1 * ms
        except Exception as exc:  # a bad frame must never end the control loop: report it and keep running
            self.detection = None
            self.status = f"Vision: skipped a frame ({str(exc).splitlines()[0][:80]})"
            self._prev = self.last_frame = None
            return False
        self._prev = frame
        self.last_frame = frame
        self.frames_processed += 1
        return True

    def subtick(self, now: float | None = None, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0) -> bool:
        """Between policy steps: a new captured frame updates the tracker. True when one was processed."""
        now = time.monotonic() if now is None else now
        self.observer.turn(own_turn_rad, own_pitch_rad)
        self._turn_acc += float(own_turn_rad or 0.0)
        frame, new = self._new_frame()
        return bool(new and self._process(frame, now))

    def step(self, now: float | None = None, own_turn_rad: float = 0.0, own_pitch_rad: float = 0.0):
        """-> (observation vector, target visible?). Never raises for 'nothing on screen'."""
        now = time.monotonic() if now is None else now
        self.observer.turn(own_turn_rad, own_pitch_rad)
        self._turn_acc += float(own_turn_rad or 0.0)
        self.observer.update_fov()
        frame, new = self._new_frame()
        if frame is None:
            self.detection = None
            self.status = getattr(self.source, "error", None) or "No Minecraft frame - click into the Minecraft window"
            self.observer.reset()
            return np.zeros(self.observer.obs_dim, dtype=np.float32), False
        if new and not self._process(frame, now):
            self.observer.reset()
            return np.zeros(self.observer.obs_dim, dtype=np.float32), False
        if self.detection is None:
            self.status = NO_TARGET
            if not self.observer.visible(now):
                self.observer.reset()
                return np.zeros(self.observer.obs_dim, dtype=np.float32), False
        else:
            m = measure(self.detection, self.observer.vfov)
            self.status = (f"Target locked: {m['dist']:.1f} blocks, yaw {m['yaw_offset']:+.2f}, confidence {self.detection.score:.0%}"
                           f"{', nameplate' if self.detection.nameplate else ''}")
        return np.asarray(build_obs(self.observer.full_features(now)), dtype=np.float32), True

    def debug_jpeg(self, now: float | None = None, min_interval: float = 0.2) -> bytes | None:
        """The preview JPEG, at most ~5 per second, and only while the dashboard polls /api/screen/debug.jpg (None otherwise)."""
        now = time.monotonic() if now is None else now
        if now > self.debug_until or self.last_frame is None or now - self._debug_at < min_interval:
            return None
        self._debug_at = now
        try:
            return render_debug(self.last_frame, self.detection, self.status)
        except Exception:  # the preview is optional: never let it stop Screen Control
            return None

    def info(self) -> dict:
        d = self.detection
        m = None if d is None else measure(d, self.observer.vfov)
        grab = getattr(self.source, "grab_ms", None)
        return {"status": self.status, "fps": round(self.source.measured_fps(), 1), "require_nameplate": self.require_nameplate,
                "target_fps": getattr(self.source, "fps", None), "capture": getattr(self.source, "backend_name", None),
                "tracking": self.observer.tracker.mode,
                "capture_ms": None if grab is None else round(grab, 1), "vision_ms": None if self.step_ms is None else round(self.step_ms, 1),
                "own_hp": self.observer.own_hp, "static_filter": self.static_filter, "static_rejected": self.stats.get("static", 0),
                "lock_hysteresis_ms": int(round(self.observer.tracker.lost_s * 1000)),
                "target_found": d is not None, "confidence": None if d is None else round(d.score, 2),
                "yaw_offset": None if m is None else round(m["yaw_offset"], 3), "distance": None if m is None else round(m["dist"], 1),
                "box": None if d is None else [round(d.x0), round(d.y0), round(d.x1), round(d.y1), d.frame_w, d.frame_h]}
