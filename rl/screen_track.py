"""Screen Control tracking and self-state (pure NumPy / math, unit-tested on any OS).

* KalmanCV / TargetTracker: a constant-velocity Kalman filter per channel (world bearing, world elevation, distance, feet
  height) fed by every captured frame (30-240 FPS). The policy still steps at 20 Hz; at each step it reads the filtered
  estimate extrapolated to that instant, so capture / detection latency and detector jitter never reach the observation.
  Angles live in the WORLD frame (the measurement plus the camera turn we sent), so our own mouse motion is never mistaken
  for target motion. `screen.tracking`: "kalman" (default), "ema" (exponential smoothing) or "off" (raw frame differences).
* SelfState: what only this side knows about its own body, dead-reckoned from the keys it pressed (vanilla jump arc, walk /
  sprint speed, fall distance, blocking, selected hotbar slot, item cooldowns) - the observation fields the screen cannot see.
* KIT_ITEMS: hotbar slot n (1-9) -> item, the same fixed layout as bot/kit.js HOTBAR / ITEM_ACTIONS (a test keeps them equal).
* SearchSweep: the Roam / Hunter search (screen.auto_search) - nobody on screen past the lock hysteresis -> sweep the camera,
  run forward, jump, and get out of wall stalls; cancelled the moment a target shows up.
* limit_turn: the anti-snap clamp (screen.max_turn_deg_per_frame) on one camera turn.
"""
from __future__ import annotations

import math

# bot/kit.js ITEM_ACTIONS: item action n = hotbar slot n (1-9); 0 keeps the current item.
HOTBAR_ITEMS = [None, "sword", "axe", "bow", "wind_charge", "ender_pearl", "cobweb", "golden_apple", "heal_potion", "buff_potion"]
# bot/kit.js PRESETS: hotbar items and the offhand shield of each kit preset.
KIT_ITEMS = {
    "sword": ({"sword"}, False),
    "axe_shield": ({"sword", "axe"}, True),
    "uhc": ({"sword", "axe", "bow", "golden_apple"}, True),
    "smp": ({"sword", "axe", "wind_charge", "ender_pearl", "golden_apple"}, True),
    "mace": ({"sword", "axe", "wind_charge", "golden_apple"}, True),
    "potpvp": ({"sword", "golden_apple", "heal_potion", "buff_potion"}, False),
    "utility": ({"sword", "axe", "bow", "wind_charge", "ender_pearl", "cobweb", "golden_apple", "heal_potion", "buff_potion"}, True),
}
KIT_ALIASES = {"sword": "sword", "axe": "axe_shield", "axe_shield": "axe_shield", "shield": "axe_shield", "utility": "utility",
               "full": "utility", "uhc": "uhc", "diamond": "uhc", "smp": "smp", "mace": "mace", "wind": "mace", "potpvp": "potpvp", "pot": "potpvp", "pots": "potpvp"}
# seconds an item stays "not ready" after it was used (vanilla cooldowns / use times; counts are unknown on screen)
ITEM_COOLDOWN_S = {"wind_charge": 0.5, "ender_pearl": 1.0, "cobweb": 0.5, "golden_apple": 2.0, "heal_potion": 1.0,
                   "buff_potion": 30.0, "bow": 1.0}
READY_FIELD = {"wind_charge": "wind_ready", "ender_pearl": "pearl_ready", "cobweb": "web_ready", "golden_apple": "apple_ready",
               "heal_potion": "heal_ready", "buff_potion": "buff_ready", "bow": "bow_ready"}

WALK_SPEED = 4.317 / 20.0  # blocks per tick
SPRINT_SPEED = 5.612 / 20.0
JUMP_VY = 0.42
GRAVITY = 0.08
DRAG = 0.98
SPRINT_FOV_SCALE = 1.15  # vanilla sprint FOV boost at fovEffectScale 1.0


def kit_of(name) -> str:
    return KIT_ALIASES.get(str(name or "").lower(), "sword")


def decay(since_s: float | None, window_s: float = 0.5) -> float:
    """1 right after an event, linearly down to 0 after `window_s` (bot/agent.js decay(..., 500))."""
    if since_s is None or since_s < 0:
        return 0.0
    return max(0.0, 1.0 - since_s / window_s)


def effective_vfov(base_deg: float, sprinting: bool, effect_scale: float = 1.0) -> float:
    """Sprinting widens Minecraft's FOV (x1.15 at FOV Effects 100 %): distances and angles must use the wider view."""
    if not sprinting:
        return float(base_deg)
    return float(base_deg) * (1.0 + (SPRINT_FOV_SCALE - 1.0) * max(0.0, min(1.0, float(effect_scale))))


def wrap_angle(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


class KalmanCV:
    """1-D constant-velocity Kalman filter. x = [position, velocity per second]."""

    def __init__(self, z: float, t: float, r: float, q: float, v_var: float = 4.0):
        self.x = [float(z), 0.0]
        self.P = [[float(r), 0.0], [0.0, float(v_var)]]
        self.r, self.q, self.t = float(r), float(q), float(t)

    def predict(self, dt: float) -> None:
        if dt <= 0:
            return
        p, v = self.x
        self.x = [p + v * dt, v]
        (a, b), (c, d) = self.P
        q = self.q
        # P = F P F^T + Q (white-acceleration noise)
        a2 = a + dt * (b + c) + dt * dt * d + q * dt ** 3 / 3.0
        b2 = b + dt * d + q * dt * dt / 2.0
        c2 = c + dt * d + q * dt * dt / 2.0
        d2 = d + q * dt
        self.P = [[a2, b2], [c2, d2]]

    def update(self, z: float, t: float) -> None:
        self.predict(t - self.t)
        self.t = max(self.t, float(t))
        (a, b), (c, d) = self.P
        s = a + self.r
        k0, k1 = a / s, c / s
        y = float(z) - self.x[0]
        self.x = [self.x[0] + k0 * y, self.x[1] + k1 * y]
        self.P = [[(1 - k0) * a, (1 - k0) * b], [c - k1 * a, d - k1 * b]]

    def at(self, t: float, horizon: float = 0.1) -> tuple[float, float]:
        dt = max(0.0, min(horizon, float(t) - self.t))
        return self.x[0] + self.x[1] * dt, self.x[1]


class _Ema:
    """Exponential smoothing with a smoothed finite-difference velocity (screen.tracking = "ema")."""

    def __init__(self, z, t, alpha=0.5):
        self.p, self.v, self.t, self.alpha = float(z), 0.0, float(t), alpha

    def update(self, z, t):
        dt = float(t) - self.t
        prev = self.p
        self.p += self.alpha * (float(z) - self.p)
        if dt > 1e-4:
            self.v += self.alpha * ((self.p - prev) / dt - self.v)
        self.t = max(self.t, float(t))

    def at(self, t, horizon=0.1):
        return self.p + self.v * max(0.0, min(horizon, float(t) - self.t)), self.v


class _Raw:
    """No filtering: the last measurement and the plain difference to the one before (screen.tracking = "off")."""

    def __init__(self, z, t):
        self.p, self.v, self.t = float(z), 0.0, float(t)

    def update(self, z, t):
        dt = float(t) - self.t
        if dt > 1e-4:
            self.v = (float(z) - self.p) / dt
        self.p, self.t = float(z), max(self.t, float(t))

    def at(self, t, horizon=0.1):
        return self.p, self.v


# measurement noise r (variance) and process noise q per channel: radians / blocks
CHANNELS = {"bearing": (0.004 ** 2, 30.0), "elev": (0.004 ** 2, 20.0), "dist": (0.12 ** 2, 25.0), "feet": (0.05 ** 2, 30.0)}
LOST_RESET_S = 0.35  # the track is dropped after this long without a detection (screen.lock_hysteresis_ms default 350)


class TargetTracker:
    def __init__(self, mode: str = "kalman", lost_s: float = LOST_RESET_S):
        self.mode = mode if mode in ("kalman", "ema", "off") else "kalman"
        self.lost_s = max(0.05, min(2.0, float(lost_s)))  # target-lock hysteresis: a lost target stays locked this long
        self.filters: dict = {}
        self.last_seen = None
        self.updates = 0

    def reset(self) -> None:
        self.filters.clear()
        self.last_seen = None

    def _new(self, ch, z, t):
        if self.mode == "ema":
            return _Ema(z, t)
        if self.mode == "off":
            return _Raw(z, t)
        r, q = CHANNELS[ch]
        return KalmanCV(z, t, r, q)

    def update(self, meas: dict, t: float) -> None:
        if self.last_seen is not None and t - self.last_seen > self.lost_s:
            self.filters.clear()
        for ch, z in meas.items():
            if z is None or not math.isfinite(z):
                continue
            f = self.filters.get(ch)
            if f is None:
                self.filters[ch] = self._new(ch, z, t)
            else:
                if ch == "bearing":  # keep the angle continuous across +-pi
                    z = f.x[0] + wrap_angle(z - f.x[0]) if isinstance(f, KalmanCV) else f.p + wrap_angle(z - f.p)
                f.update(z, t)
        self.last_seen = t
        self.updates += 1

    def lost(self, t: float) -> bool:
        return self.last_seen is None or t - self.last_seen > self.lost_s

    def estimate(self, t: float) -> dict:
        """{channel: (value at t, velocity per second)} - extrapolated at most 100 ms past the newest frame."""
        return {ch: f.at(t) for ch, f in self.filters.items()}


class SelfState:
    """Own body, dead-reckoned from the inputs this side sent (the screen shows none of it reliably)."""

    def __init__(self, kit: str = "sword"):
        self.kit = kit_of(kit)
        self.items, self.shield = KIT_ITEMS[self.kit]
        self.slot = 1  # the kit layout starts on the sword
        self.y = self.vy = self.fall = 0.0
        self.airborne = False
        self.speed = 0.0
        self.sprinting = False
        self.blocking = False
        self.used: dict = {}  # item -> time it was used (item cooldowns)

    def tick(self, keys: set, blocking: bool, now: float) -> None:
        """One 50 ms policy tick with these keys held."""
        if "jump" in keys and not self.airborne:
            self.airborne, self.vy = True, JUMP_VY
        if self.airborne:
            self.y += self.vy
            if self.vy < 0:
                self.fall += -self.vy
            self.vy = (self.vy - GRAVITY) * DRAG
            if self.y <= 0.0:
                self.y, self.vy, self.airborne, self.fall = 0.0, 0.0, False, 0.0
        self.sprinting = "sprint" in keys and "forward" in keys
        moving = bool(keys & {"forward", "back", "left", "right"})
        want = (SPRINT_SPEED if self.sprinting else WALK_SPEED) if moving else 0.0
        if blocking:
            want *= 0.2  # raising a shield slows you to a crawl
        self.speed += 0.45 * (want - self.speed)
        self.blocking = bool(blocking)

    def select(self, slot: int) -> None:
        if 1 <= int(slot) <= 9:
            self.slot = int(slot)

    def use_item(self, now: float) -> None:
        item = HOTBAR_ITEMS[self.slot] if 0 <= self.slot < len(HOTBAR_ITEMS) else None
        if item in ITEM_COOLDOWN_S:
            self.used[item] = now

    def fields(self, now: float) -> dict:
        out = {"self_vy": self.vy if self.airborne else 0.0, "on_ground": not self.airborne, "fall_dist": self.fall,
               "self_speed": self.speed, "sprinting": self.sprinting, "self_in_web": False,
               "weapon_axe": HOTBAR_ITEMS[self.slot] == "axe", "blocking": self.blocking, "shield_cd": 0.0,
               "has_shield": self.shield, "draw_progress": 0.0, "busy": False}
        for item, field in READY_FIELD.items():
            last = self.used.get(item)
            out[field] = item in self.items and (last is None or now - last >= ITEM_COOLDOWN_S[item])
        return out


# ---------------------------------------------------------------------------------------------------- Roam / Hunter search
SEARCH_DEFAULTS = {"sweep_deg": 85.0, "speed_deg_s": 140.0, "jump_every_s": 1.6, "stall_s": 0.45, "turn_deg": 110.0}
STALL_MOTION = 1.5  # grey levels: the ground band changed less than this between frames (own turn removed) = not moving
JUMP_HOLD_S = 0.1  # a periodic jump is a 2-tick tap
STALL_JUMP_HOLD_S = 0.15
MAX_LEVEL_STEP_DEG = 5.0  # the pitch eases back to level at most this much per tick


def limit_turn(yaw_deg: float, pitch_deg: float, max_deg: float) -> tuple[float, float]:
    """Anti-snap: scale a camera turn (degrees) so its length is at most `max_deg`, keeping its direction. max_deg <= 0 = no limit."""
    if not max_deg or max_deg <= 0:
        return float(yaw_deg), float(pitch_deg)
    n = math.hypot(yaw_deg, pitch_deg)
    if n <= max_deg or n == 0:
        return float(yaw_deg), float(pitch_deg)
    k = max_deg / n
    return yaw_deg * k, pitch_deg * k


def search_cfg(screen_settings: dict | None) -> dict:
    """screen.search_* settings -> SearchSweep keyword arguments (bad values fall back to the defaults)."""
    sc = screen_settings or {}
    out = dict(SEARCH_DEFAULTS)
    for key, name, lo, hi in (("sweep_deg", "search_sweep_deg", 10.0, 180.0), ("speed_deg_s", "search_speed_deg_s", 20.0, 720.0),
                              ("jump_every_s", "search_jump_every_s", 0.3, 30.0), ("stall_s", "search_stall_s", 0.15, 5.0),
                              ("turn_deg", "search_turn_deg", 30.0, 180.0)):
        try:
            v = float(sc.get(name, out[key]))
            if math.isfinite(v):
                out[key] = max(lo, min(hi, v))
        except (TypeError, ValueError):
            pass
    return out


class SearchSweep:
    """Roam / Hunter search (screen.auto_search). With no target on screen past the lock hysteresis, each 50 ms tick:

      * the camera sweeps the yaw +-sweep_deg around the heading at speed_deg_s (a triangle wave, first to the left) while the
        pitch eases back to level (the pitch Screen Control started at);
      * W + Sprint run forward, with a jump tap every jump_every_s;
      * visual wall-stall avoidance: note_motion() gets the ground band's change for every frame (rl/screen_vision.ego_motion,
        our own turn removed). Still for stall_s while running = pushing into something: jump; still stuck stall_s after that
        jump = turn the heading by turn_deg (alternating sides) at twice the sweep speed, then sweep on.

    cancel() stops it at once (the controller calls it on the very frame a target appears). Pure: no input of its own, the
    ScreenController sends what step() returns."""

    def __init__(self, sweep_deg: float = 85.0, speed_deg_s: float = 140.0, jump_every_s: float = 1.6, stall_s: float = 0.45,
                 turn_deg: float = 110.0):
        self.sweep, self.speed = float(sweep_deg), float(speed_deg_s)
        self.jump_every_s, self.stall_s, self.turn_deg = float(jump_every_s), float(stall_s), float(turn_deg)
        self.active = False
        self.phase = "idle"
        self.offset = 0.0  # yaw offset from the heading (degrees, + = left)
        self.dir = 1.0
        self.last = None
        self.next_jump = 0.0
        self.jump_until = -1.0
        self.still_since = None
        self.jumped_at = None
        self.turn_left = 0.0  # avoidance turn still to send (degrees, + = left)
        self.turn_side = 1.0
        self.searches = self.stalls = self.turns = 0
        self.started_at = None

    def start(self, now: float) -> bool:
        if self.active:
            return False
        self.active, self.phase = True, "sweep"
        self.offset, self.dir = 0.0, 1.0
        self.started_at = now
        self.last = now - 0.05  # the very first tick already turns (one 50 ms step of the sweep)
        self.next_jump = now + self.jump_every_s
        self.jump_until = -1.0
        self.still_since = self.jumped_at = None
        self.turn_left = 0.0
        self.searches += 1
        return True

    def cancel(self) -> bool:
        """Stop searching (a target appeared, control stopped, paused). True when a search was running."""
        was = self.active
        self.active, self.phase = False, "idle"
        self.turn_left = 0.0
        self.still_since = self.jumped_at = None
        return was

    def note_motion(self, motion, now: float) -> None:
        """Ground-band change of the newest frame (None = cannot tell: plain floor, first frame)."""
        if not self.active or motion is None or self.turn_left:
            return
        if motion < STALL_MOTION:
            if self.still_since is None:
                self.still_since = now
        else:
            self.still_since = self.jumped_at = None

    def step(self, now: float, pitch_deg: float = 0.0) -> dict:
        """One tick -> {"yaw": degrees to turn (+ = left), "pitch": degrees (+ = up), "keys": set of actions, "phase": str}.
        `pitch_deg` = how far the camera is above the level it started at."""
        self.start(now)
        dt = max(0.0, min(0.2, now - (self.last if self.last is not None else now)))
        self.last = now
        keys = {"forward", "sprint"}
        if self.still_since is not None and now - self.still_since >= self.stall_s:
            if self.jumped_at is None:  # pushing into a block: try to jump onto it
                self.jumped_at, self.jump_until = now, now + STALL_JUMP_HOLD_S
                self.stalls += 1
                self.phase = "stall_jump"
            elif now - self.jumped_at >= self.stall_s:  # a wall: turn away from it
                self.turn_left += self.turn_side * self.turn_deg
                self.turn_side = -self.turn_side
                self.turns += 1
                self.still_since = self.jumped_at = None
        if now >= self.next_jump:
            self.jump_until = max(self.jump_until, now + JUMP_HOLD_S)
            self.next_jump = now + self.jump_every_s
        if now < self.jump_until:
            keys.add("jump")
        yaw = 0.0
        if self.turn_left:
            part = min(abs(self.turn_left), 2.0 * self.speed * dt)
            part = part if self.turn_left > 0 else -part
            self.turn_left -= part
            if abs(self.turn_left) < 1e-6:
                self.turn_left = 0.0
            yaw = part
            self.phase = "stall_turn"
        else:
            new = self.offset + self.dir * self.speed * dt
            if new > self.sweep:
                new, self.dir = 2.0 * self.sweep - new, -1.0
            elif new < -self.sweep:
                new, self.dir = -2.0 * self.sweep - new, 1.0
            yaw = new - self.offset
            self.offset = new
            if self.phase != "stall_jump" or now >= self.jump_until:
                self.phase = "sweep"
        pitch = max(-MAX_LEVEL_STEP_DEG, min(MAX_LEVEL_STEP_DEG, -0.3 * float(pitch_deg or 0.0)))
        return {"yaw": yaw, "pitch": pitch, "keys": keys, "phase": self.phase}

    def info(self) -> dict:
        return {"active": self.active, "phase": self.phase, "searches": self.searches, "stalls": self.stalls, "turns": self.turns,
                "offset": round(self.offset, 1), "sweep_deg": self.sweep, "speed_deg_s": self.speed}
