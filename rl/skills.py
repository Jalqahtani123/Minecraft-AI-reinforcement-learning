"""Modular skills: every folder in skills/ with a valid skill.json is one toggleable PvP skill.

    skills/<id>/skill.json     manifest (id, name, description, category, enabled_by_default, ...)
    skills/<id>/hooks.py       optional Python hooks (see skills/_template/)

A skill *claims* reward keys (config/rewards.json) and item actions (kit slots). While a skill is switched off,
the rewards it claims are not paid and the item actions it claims are masked to "keep the current item", so a brain
can be trained (or deployed) with just the skills you want. Keys that no skill claims (winning, dying, hit_landed,
damage_taken, ...) always stay active.

Every skill is in one of three modes (stored per brain as `skill_modes` in models/<name>/metadata.json and as the session
value in config/settings.json under `"skills": {"modes": {id: mode}, "enabled": [...], "disabled": [...]}`):

  active  Train & Use: the skill's rewards are paid and the policy may change freely.
  frozen  Use & Protect: the skill's items stay usable, but its rewards are NOT paid and a snapshot in
          models/<name>/frozen_skills/<id>/ is enforced during PPO updates (see rl/frozen.py), so nothing else you train
          can make the policy forget it.
  off     Disabled: no rewards, no items. An existing frozen snapshot stays on disk untouched.

`enabled` = active + frozen ids and `disabled` = off ids are still written for older readers. A skill with no saved mode
uses its `enabled_by_default` (active / off). This module is dependency-free (numpy is imported lazily) so it can be unit-tested without torch.
The Node side (bot/skills.js) implements the same discovery rules for the dashboard.
"""
from __future__ import annotations

import importlib.util
import json
import re
from pathlib import Path

from rl.config import CONFIG_DIR, ROOT

SKILLS_DIR = ROOT / "skills"
MANIFEST = "skill.json"
ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,47}$")
CATEGORIES = ("combat", "movement", "utility", "team")
# Item action head (index = action code, 0 = keep the current item). Mirrors ITEM_ACTIONS in bot/kit.js.
MODES = ("active", "frozen", "off")
ITEM_ACTIONS = (None, "sword", "axe", "bow", "wind_charge", "ender_pearl", "cobweb", "golden_apple", "heal_potion", "buff_potion")

# Category Reward Freeze Switches: config/settings.json `rewards_enabled` {category: bool} (all true by default). Every reward key
# of a category that is switched off is unioned into SkillSet.blocked_rewards, so it pays 0 from the next rollout while the saved
# weights in config/rewards.json stay untouched. Mirrors REWARD_CATEGORIES in bot/rewards.js (a test keeps them equal).
REWARD_CATEGORIES = {
    "aim_crosshair": ("crosshair_lock_per_tick", "on_target_hit_bonus", "facing_away_per_tick", "facing_away_angle_deg",
                      "close_engagement_bonus"),
    "melee_combos": ("hit_landed", "combo_2_bonus", "combo_3_bonus", "combo_4_bonus", "forward_pressure_bonus", "missed_swing_penalty",
                     "early_swing_penalty", "sprint_crit_bonus", "falling_crit_bonus", "w_tap_combo_bonus", "hit_select_bonus"),
    "movement_spacing": ("jump_reset_bonus", "strafe_switch_bonus", "empty_jump_penalty", "optimal_spacing_per_tick", "spacing_min",
                         "spacing_max", "passive_stall_per_s", "stall_grace_s"),
    "shields_utility": ("shield_disable_bonus", "shield_block_bonus", "wind_charge_play_bonus", "pearl_play_bonus", "cobweb_trap_bonus",
                        "bow_hit_bonus", "smart_heal_bonus", "wasted_heal_penalty"),
    "survival_match": ("kill_win", "death_loss", "damage_taken", "ring_out_penalty", "outnumbered_retreat_bonus"),
}


def normalize_categories(saved) -> dict[str, bool]:
    """{category: bool} with every category present: anything but an explicit false is on."""
    saved = saved if isinstance(saved, dict) else {}
    return {cid: saved.get(cid) is not False for cid in REWARD_CATEGORIES}


def category_blocked(saved) -> set[str]:
    """The reward keys a rewards_enabled map freezes."""
    on = normalize_categories(saved)
    return {k for cid, keys in REWARD_CATEGORIES.items() if not on[cid] for k in keys}


class SkillError(ValueError):
    pass


def _str_list(value, field: str) -> list[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(x, str) and x for x in value):
        raise SkillError(f"'{field}' must be a list of strings")
    return list(dict.fromkeys(value))


def _hook_defs(value, field: str) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(x, dict) and isinstance(x.get("name"), str) for x in value):
        raise SkillError(f"'{field}' must be a list of objects with a 'name'")
    return [{"name": x["name"], "description": str(x.get("description", ""))} for x in value]


def _heads(value) -> list[int]:
    """Action heads (indices into action_dims) a frozen skill protects; empty = all heads."""
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(x, int) and not isinstance(x, bool) and 0 <= x < 32 for x in value):
        raise SkillError("'heads' must be a list of action-head indices")
    return sorted(set(value))


def validate_manifest(data, folder: str) -> dict:
    """Normalised manifest, or SkillError. The folder name is the skill id."""
    if not isinstance(data, dict):
        raise SkillError("skill.json must be a JSON object")
    sid = data.get("id")
    if sid != folder:
        raise SkillError(f"id '{sid}' must equal the folder name '{folder}'")
    if not ID_RE.match(sid):
        raise SkillError("id: lowercase letters, digits and _ only (start with a letter)")
    name = data.get("name")
    if not isinstance(name, str) or not name.strip():
        raise SkillError("'name' is required")
    category = data.get("category", "combat")
    if category not in CATEGORIES:
        raise SkillError(f"'category' must be one of {', '.join(CATEGORIES)}")
    items = _str_list(data.get("items"), "items")
    bad = [i for i in items if i not in ITEM_ACTIONS]
    if bad:
        raise SkillError(f"unknown item(s) {', '.join(bad)} (valid: {', '.join(i for i in ITEM_ACTIONS if i)})")
    hooks = data.get("hooks") or {}
    if not isinstance(hooks, dict):
        raise SkillError("'hooks' must be an object like {\"python\": \"hooks.py\"}")
    py = hooks.get("python")
    if py is not None and (not isinstance(py, str) or not re.match(r"^[A-Za-z0-9_]+\.py$", py)):
        raise SkillError("hooks.python must be a plain file name inside the skill folder, e.g. hooks.py")
    return {
        "id": sid,
        "name": name.strip(),
        "description": str(data.get("description", "")),
        "category": category,
        "enabled_by_default": bool(data.get("enabled_by_default", True)),
        "version": str(data.get("version", "1.0.0")),
        "rewards": _str_list(data.get("rewards"), "rewards"),
        "items": items,
        "heads": _heads(data.get("heads")),
        "observation_hooks": _hook_defs(data.get("observation_hooks"), "observation_hooks"),
        "action_hooks": _hook_defs(data.get("action_hooks"), "action_hooks"),
        "reward_hooks": _hook_defs(data.get("reward_hooks"), "reward_hooks"),
        "hooks": {"python": py} if py else {},
    }


def discover(skills_dir=SKILLS_DIR, report: list | None = None) -> dict[str, dict]:
    """{id: manifest} for every valid skills/<id>/skill.json. Folders starting with _ or . are ignored.

    Invalid skills are skipped (never fatal); their problems are appended to `report` as (folder, message)."""
    out: dict[str, dict] = {}
    root = Path(skills_dir)
    if not root.is_dir():
        return out
    for folder in sorted(root.iterdir(), key=lambda p: p.name):
        if not folder.is_dir() or folder.name.startswith(("_", ".")):
            continue
        file = folder / MANIFEST
        if not file.is_file():
            continue
        try:
            manifest = validate_manifest(json.loads(file.read_text(encoding="utf-8")), folder.name)
        except (OSError, ValueError) as exc:  # SkillError is a ValueError, so is JSONDecodeError
            if report is not None:
                report.append((folder.name, str(exc)))
            continue
        out[manifest["id"]] = manifest
    return out


def resolve_modes(manifests: dict[str, dict], saved: dict | None) -> dict[str, str]:
    """{id: mode}. Explicit `modes` win, then the legacy enabled / disabled lists, then enabled_by_default."""
    saved = saved if isinstance(saved, dict) else {}
    modes = saved.get("modes") if isinstance(saved.get("modes"), dict) else {}
    on = {s for s in saved.get("enabled") or [] if isinstance(s, str)}
    off = {s for s in saved.get("disabled") or [] if isinstance(s, str)}
    out = {}
    for sid, m in manifests.items():
        if modes.get(sid) in MODES:
            out[sid] = modes[sid]
        elif sid in on or (sid not in off and m["enabled_by_default"]):
            out[sid] = "active"
        else:
            out[sid] = "off"
    return out


def state_for(manifests: dict[str, dict], modes: dict[str, str] | list[str]) -> dict:
    """The skills section stored in config/settings.json. A plain list means those ids are active, the rest off."""
    if not isinstance(modes, dict):
        modes = {sid: "active" for sid in modes}
    full = {sid: modes.get(sid) if modes.get(sid) in MODES else "off" for sid in manifests}
    return {"modes": full, "enabled": [s for s, m in full.items() if m != "off"], "disabled": [s for s, m in full.items() if m == "off"]}


class SkillSet:
    """The skills that are on right now, with the reward / action gating they imply."""

    def __init__(self, enabled: list[str] | None = None, skills_dir=SKILLS_DIR, settings_file: Path | None = None,
                 modes: dict[str, str] | None = None):
        self.skills_dir = Path(skills_dir)
        self.settings_file = Path(settings_file) if settings_file else CONFIG_DIR / "settings.json"
        self._mtimes: tuple | None = None
        self._hooks: dict[str, object] = {}
        self._warned: set[str] = set()
        self.manifests: dict[str, dict] = {}
        self.enabled: list[str] = []  # active + frozen
        self.modes: dict[str, str] = {}
        self.categories: dict[str, bool] = normalize_categories(None)  # rewards_enabled (Category Reward Freeze Switches)
        if enabled is None and modes is None:
            self.reload(force=True)
        else:
            self.manifests = discover(self.skills_dir)
            given = modes if modes is not None else {s: "active" for s in enabled}
            self.modes = {sid: (given.get(sid) if given.get(sid) in MODES else "off") for sid in self.manifests}
            self._derive()

    # ---- state ------------------------------------------------------------------------------------
    def _stamp(self) -> tuple:
        def mt(p: Path) -> float:
            try:
                return p.stat().st_mtime
            except OSError:
                return 0.0
        return (mt(self.settings_file), mt(self.skills_dir), *(mt(f / MANIFEST) for f in sorted(self.skills_dir.glob("*")) if f.is_dir()))

    def reload(self, force: bool = False) -> bool:
        """Re-read skills/ and config/settings.json when either changed. True if the enabled set changed."""
        stamp = self._stamp()
        if not force and stamp == self._mtimes:
            return False
        self._mtimes = stamp
        try:
            data = json.loads(self.settings_file.read_text(encoding="utf-8"))
            saved, cats = data.get("skills"), data.get("rewards_enabled")
        except (OSError, ValueError, AttributeError):
            saved, cats = None, None
        before = (dict(self.modes), dict(self.categories))
        self.manifests = discover(self.skills_dir)
        self.modes = resolve_modes(self.manifests, saved)
        self.categories = normalize_categories(cats)
        self._derive()
        return before != (self.modes, self.categories)

    def set_categories(self, saved) -> None:
        """Apply a rewards_enabled map directly (tests, the trainer's settings push)."""
        self.categories = normalize_categories(saved)
        self._derive()

    def _derive(self) -> None:
        self.enabled = [s for s, m in self.modes.items() if m != "off"]
        self.frozen = [s for s, m in self.modes.items() if m == "frozen"]
        active = [self.manifests[s] for s, m in self.modes.items() if m == "active"]
        usable = [self.manifests[s] for s in self.enabled]
        claimed_r = {k for m in self.manifests.values() for k in m["rewards"]}
        claimed_i = {k for m in self.manifests.values() for k in m["items"]}
        # Only ACTIVE skills are paid: a frozen skill keeps acting but its rewards can no longer reshape it. A frozen reward
        # category (rewards_enabled) is unioned in: its keys pay 0 whatever the skills say.
        self.blocked_by_category = category_blocked(self.categories)
        self.blocked_rewards = (claimed_r - {k for m in active for k in m["rewards"]}) | self.blocked_by_category
        self.blocked_items = claimed_i - {k for m in usable for k in m["items"]}
        self._item_mask = [i != 0 and ITEM_ACTIONS[i] in self.blocked_items for i in range(len(ITEM_ACTIONS))]
        self._hooks = {}

    # ---- gating -------------------------------------------------------------------------------------
    def reward_allowed(self, key: str) -> bool:
        return key not in self.blocked_rewards

    def mask_actions(self, actions):
        """actions: int array [..., heads]; the item head (last) is reset to 0 for items no enabled skill uses."""
        import numpy as np

        out = np.array(actions, copy=True)
        if self.blocked_items and out.shape[-1] >= 1:
            item = out[..., -1]
            valid = (item >= 0) & (item < len(self._item_mask))
            blocked = np.zeros(item.shape, dtype=bool)
            blocked[valid] = np.array(self._item_mask)[item[valid]]
            item[blocked] = 0
        for hook in self._hook_fns("mask_action"):
            out = self._call(hook, "mask_action", out, out)
        return out

    def adjust_reward(self, ev: dict, reward: float, values: dict) -> float:
        for hook in self._hook_fns("adjust_reward"):
            reward = self._call(hook, "adjust_reward", reward, reward, ev, values)
        return reward

    # ---- optional python hooks ---------------------------------------------------------------------
    def _hook_fns(self, name: str) -> list:
        fns = []
        for sid in self.enabled:
            file = self.manifests[sid]["hooks"].get("python")
            if not file:
                continue
            if sid not in self._hooks:
                self._hooks[sid] = self._load_hooks(sid, self.skills_dir / sid / file)
            mod = self._hooks[sid]
            fn = getattr(mod, name, None) if mod else None
            if callable(fn):
                fns.append((sid, fn))
        return fns

    def _load_hooks(self, sid: str, file: Path):
        try:
            spec = importlib.util.spec_from_file_location(f"pvp_skill_{sid}", file)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod
        except Exception as exc:  # a broken custom skill must never stop training
            print(f"[skills] could not load {file}: {exc}")
            return None

    def _call(self, hook, label: str, fallback, *args):
        """Run one hook; None or an exception keeps `fallback`, and a failing hook is reported once."""
        sid, fn = hook
        try:
            result = fn(*args)
            return fallback if result is None else result
        except Exception as exc:
            if (sid, label) not in self._warned:
                self._warned.add((sid, label))
                print(f"[skills] {sid}.{label} failed and is skipped: {exc}")
            return fallback
