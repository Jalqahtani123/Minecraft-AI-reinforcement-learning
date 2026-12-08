"""Screen Control tracking and self-state (pure NumPy / math, unit-tested on any OS).

* KalmanCV / TargetTracker: a constant-velocity Kalman filter per channel (world bearing, world elevation, distance, feet
  height) fed by every captured frame (30-240 FPS). The policy still steps at 20 Hz; at each step it reads the filtered
  estimate extrapolated to that instant, so capture / detection latency and detector jitter never reach the observation.
  Angles live in the WORLD frame (the measurement plus the camera turn we sent), so our own mouse motion is never mistaken
  for target motion. `screen.tracking`: "kalman" (default), "ema" (exponential smoothing) or "off" (raw frame differences).
* SelfState: what only this side knows about its own body, dead-reckoned from the keys it pressed (vanilla jump arc, walk /
  sprint speed, fall distance, blocking, selected hotbar slot, item cooldowns) - the observation fields the screen cannot see.
* KIT_ITEMS: hotbar slot n (1-9) -> item, the same fixed layout as bot/kit.js HOTBAR / ITEM_ACTIONS (a test keeps them equal).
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
    "utility": ({"sword", "axe", "bow", "wind_charge", "ender_pearl", "cobweb", "golden_apple", "heal_potion", "buff_potion"}, True),
}
KIT_ALIASES = {"sword": "sword", "axe": "axe_shield", "axe_shield": "axe_shield", "shield": "axe_shield", "utility": "utility",
               "full": "utility", "uhc": "uhc", "diamond": "uhc", "smp": "smp", "mace": "mace", "wind": "mace"}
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
LOST_RESET_S = 0.35  # the track is dropped after this long without a detection


class TargetTracker:
    def __init__(self, mode: str = "kalman"):
        self.mode = mode if mode in ("kalman", "ema", "off") else "kalman"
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
        if self.last_seen is not None and t - self.last_seen > LOST_RESET_S:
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
        return self.last_seen is None or t - self.last_seen > LOST_RESET_S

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
