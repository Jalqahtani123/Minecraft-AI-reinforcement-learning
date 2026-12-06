"""Optional Python hooks for a skill. Every function is optional; return None to change nothing.

The trainer imports this file only while the skill is switched on. A hook that raises is reported once and skipped,
so a bug here can never stop training.
"""


def adjust_reward(reward, ev, values):
    """Called for every bot every tick after the configured rewards were summed.

    reward  float  the reward so far          ev      dict   events of this tick (hit, miss, damage_taken, dist, ...)
    values  dict   config/rewards.json weights
    Return the new reward, e.g. `return reward + 0.01 if ev.get("hit") else reward`.
    """
    return None


def mask_action(actions):
    """Called with the learner's action array [bots, heads] before it is sent to Minecraft.

    Return a modified copy (numpy int array) to forbid or force actions; the item head is the last column.
    """
    return None
