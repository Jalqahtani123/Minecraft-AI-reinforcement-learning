'use strict';
// Live AI Combat Coach: watches the learner (Team A / Red) in the training arenas and diagnoses the last 100 engagements
// (one engagement = one finished round in one arena). Each finding has a 1-click fix that the dashboard applies through
// POST /api/coach/fix (config/rewards.json or config/settings.json; never a brain file). The fixes are root-cause diagnoses
// from the round telemetry, not one fixed answer per threshold:
//   early_swing      too many swings below the 0.90 charge        -> early_swing_penalty -0.30
//   retreat_bias     S after landing a hit instead of W           -> forward_pressure_bonus x1.5
//   crit_conversion  few falling crits per landed hit:
//                      jump-freeze (empty_jump_penalty <= -0.15 or < 10 empty jumps) -> soften empty_jump_penalty to -0.04,
//                        falling_crit_bonus 2.5
//                      jumping but swinging while still rising -> empty_jump_penalty kept gentle (-0.06), min_attack_charge 0.92,
//                        falling_crit_bonus +0.5 (max 3.0)
//                    empty_jump_penalty is never pushed harsher than -0.12 (EMPTY_JUMP_FLOOR)
//   low_hit_pct      HIT % < 30 over the last 20 rounds: Smart Swing Gate on + missed_swing_penalty -0.18, plus the dominant miss:
//                      aim drift (off-cone misses)        -> swing_aim_cone_deg 20 + crosshair_lock_per_tick 0.06
//                      reach clipping (out-of-reach)      -> max_swing_reach 3.15 + spacing_max ("ideal distance, farthest") 2.8
//                      hurtTime spam (clicks into immunity) -> w_tap_combo_bonus 1.65
//   combo_locked     damage ratio < 0.75: few jump-resets -> jump_reset_bonus 1.15 + strafe_switch_bonus 0.09;
//                      backing off too often -> damage_taken ("taking damage penalty") -0.4 + forward_pressure_bonus >= 0.75
//   too_passive      HITS/MIN < 18 while HIT % > 50               -> forward_pressure_bonus and the combo chain bonuses up
//   tick_jitter      steps drop or lag at 20+ arenas              -> Auto Arena Optimizer on, starting at 5 arenas
// A fix never contains a value that is already set (|current - suggested| < 1e-6 is stripped by pruneFix); a finding whose fix is
// left empty shows no fix at all. HIT % = landed / swung melee hits of the learner; HITS/MIN = landed hits per game minute per
// arena (20 steps = 1 s of game time, so 20x training does not inflate it).

const WINDOW = 100;
const MIN_ENGAGEMENTS = 20;
const LIMITS = { early: 12, retreat: 45, crit: 10, ack: 97, lag: 60, overfit_elo: 150, overfit_drop: 10, low_hit: 30, passive_hpm: 18, passive_hit: 50,
  dmg_ratio: 0.75, jump_reset: 25, jump_freeze: 10, harsh_jump: -0.15 }; // %, %, %, %, ms, Elo, win % points, %, hits/min, %, ratio, %, count, reward
const EMPTY_JUMP_FLOOR = -0.12; // the coach never suggests a harsher empty_jump_penalty (a jump-freeze kills crits and jump-resets)
const EPS = 1e-6;
const RECENT = 20; // rounds behind the HIT % / HITS/MIN diagnostics
const TICK_S = 0.05; // one environment step = one game tick

const blankRound = () => ({ swings: 0, early: 0, hits: 0, falling: 0, forward: 0, retreat: 0, empty: 0, chains: [], chain: 0, dealt: 0, taken: 0, ticks: 0,
  off_cone: 0, out_of_reach: 0, immune: 0, rising: 0, hurt: 0, jump_resets: 0, strafes: 0 });
const SUM_KEYS = ['swings', 'early', 'hits', 'falling', 'forward', 'retreat', 'empty', 'dealt', 'taken', 'ticks', 'off_cone', 'out_of_reach', 'immune', 'rising', 'hurt', 'jump_resets', 'strafes'];
const round2 = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : null);

class Coach {
  constructor({ window = WINDOW, minEngagements = MIN_ENGAGEMENTS } = {}) {
    this.window = window;
    this.min = minEngagements;
    this.rounds = []; // finished engagements, newest last
    this.open = new Map(); // arena index -> running round
    this.since = Date.now();
  }

  reset() {
    this.rounds = [];
    this.open.clear();
    this.since = Date.now();
  }

  /** One batched training step: every arena's result (bot/arena.js collect()). */
  record(arenas, results) {
    arenas.forEach((a, i) => {
      const r = results[i];
      if (!r || !r.ready || r.reason === 'parked') return;
      let cur = this.open.get(a.index);
      if (!cur) {
        cur = blankRound();
        this.open.set(a.index, cur);
      }
      cur.ticks += 1;
      for (const bot of r.red || []) {
        const ev = bot.events || {};
        if (ev.swing) cur.swings += 1;
        if (ev.early_swing) cur.early += 1;
        if (ev.forward_pressure) cur.forward += 1;
        if (ev.retreat) cur.retreat += 1;
        if (ev.empty_jump) cur.empty += 1;
        const why = ev.miss_reason || ev.held; // an air swing or a click the Smart Swing Gate held
        if (why === 'off_aim') cur.off_cone += 1;
        else if (why === 'out_of_reach') cur.out_of_reach += 1;
        if (ev.immune_hit) cur.immune += 1;
        if (ev.rising_swing) cur.rising += 1;
        if (ev.jump_reset) cur.jump_resets += 1;
        if (ev.strafe_switch) cur.strafes += 1;
        if (ev.hit) {
          cur.hits += 1;
          if (ev.falling_crit) cur.falling += 1;
          const combo = Number(ev.combo) || 1;
          if (combo <= 1 && cur.chain) cur.chains.push(cur.chain), (cur.chain = 0);
          cur.chain = Math.max(cur.chain + 1, combo);
        }
        const hurt = Number(ev.damage_taken) || 0;
        cur.taken += hurt;
        if (hurt > 0) cur.hurt += 1;
        if (hurt > 0 && cur.chain) cur.chains.push(cur.chain), (cur.chain = 0);
      }
      for (const bot of r.blue || []) cur.dealt += Number((bot.events || {}).damage_taken) || 0;
      if (r.done) {
        if (cur.chain) cur.chains.push(cur.chain);
        this.rounds.push({ ...cur, chain: undefined, won: r.winner === 'red', lost: r.winner === 'blue', arena: a.index, at: Date.now() });
        if (this.rounds.length > this.window) this.rounds.splice(0, this.rounds.length - this.window);
        this.open.delete(a.index);
      }
    });
  }

  /** Window metrics; `last` = only the newest `last` rounds (the HIT % / HITS/MIN diagnostics use the last 20). */
  metrics(last = null) {
    const rounds = last ? this.rounds.slice(-last) : this.rounds;
    const t = rounds.reduce((s, r) => {
      for (const k of SUM_KEYS) s[k] += r[k] || 0;
      s.chains.push(...r.chains);
      s.won += r.won ? 1 : 0;
      s.decided += r.won || r.lost ? 1 : 0;
      return s;
    }, { ...blankRound(), won: 0, decided: 0 });
    return {
      engagements: rounds.length,
      swings: t.swings,
      hits: t.hits,
      retreats: t.retreat,
      early_pct: pct(t.early, t.swings),
      hit_pct: pct(t.hits, t.swings),
      hits_per_min: t.ticks ? Math.round((10 * t.hits) / ((t.ticks * TICK_S) / 60)) / 10 : null,
      game_minutes: round2((t.ticks * TICK_S) / 60),
      retreat_pct: pct(t.retreat, t.retreat + t.forward),
      crit_pct: pct(t.falling, t.hits),
      empty_jumps: t.empty,
      rising_swings: t.rising,
      off_cone_misses: t.off_cone,
      out_of_reach_misses: t.out_of_reach,
      immune_clicks: t.immune,
      hits_taken: t.hurt,
      jump_resets: t.jump_resets,
      jump_reset_pct: pct(Math.min(t.jump_resets, t.hurt), t.hurt),
      win_pct: pct(t.won, t.decided),
      avg_combo: t.chains.length ? round2(t.chains.reduce((a, b) => a + b, 0) / t.chains.length) : null,
      damage_ratio: t.taken > 0 ? round2(t.dealt / t.taken) : null,
    };
  }

  /**
   * Findings for the dashboard card. ctx: {rewards (current config/rewards.json values), arenas (connected arena count),
   * pacer (Pacer.state()), optimizer (ArenaOptimizer state)}.
   */
  findings(ctx = {}) {
    const m = this.metrics();
    const rw = ctx.rewards || {};
    const out = [];
    const enough = m.engagements >= this.min;
    if (enough && m.swings >= 50 && m.early_pct !== null && m.early_pct >= LIMITS.early) {
      const cur = Number(rw.early_swing_penalty);
      out.push({
        id: 'early_swing',
        severity: m.early_pct >= 25 ? 'high' : 'medium',
        title: 'Early swings',
        detail: `${m.early_pct}% of swings start below the 0.90 attack charge: weak hits, no crits and no sprint knockback.`,
        metric: { label: 'Early swings', unit: '%', before: m.early_pct, target: Math.round(LIMITS.early / 2), better: 'down', max: 100 },
        fix: cur > -0.3 ? { label: 'Set early-swing penalty to -0.30', rewards: { early_swing_penalty: -0.3 } } : null,
        applied: cur <= -0.3 ? 'early_swing_penalty is already -0.30 or stronger: give it a few rollouts' : null,
      });
    }
    if (enough && m.retreats >= 8 && m.retreat_pct !== null && m.retreat_pct >= LIMITS.retreat) {
      const cur = Number(rw.forward_pressure_bonus) || 0;
      const next = round2(Math.min(2, Math.max(cur * 1.5, cur + 0.15)));
      out.push({
        id: 'retreat_bias',
        severity: m.retreat_pct >= 65 ? 'high' : 'medium',
        title: 'Retreat bias',
        detail: `${m.retreat_pct}% of the time the brain backs off (S) after landing a hit instead of keeping pressure (W).`,
        metric: { label: 'Backs off after a hit', unit: '%', before: m.retreat_pct, target: 30, better: 'down', max: 100 },
        fix: next > cur ? { label: `Boost forward pressure ${cur} -> ${next}`, rewards: { forward_pressure_bonus: next } } : null,
        applied: next > cur ? null : 'forward_pressure_bonus is at its maximum',
      });
    }
    const cb = ctx.combat || {};
    if (enough && m.hits >= 40 && m.crit_pct !== null && m.crit_pct < LIMITS.crit) out.push(critConversion(m, rw, cb));
    const recent = this.metrics(RECENT);
    const enoughRecent = recent.engagements >= RECENT;
    if (enoughRecent && recent.swings >= 30 && recent.hit_pct !== null && recent.hit_pct < LIMITS.low_hit) out.push(lowHitPct(recent, rw, cb));
    if (enough && m.damage_ratio !== null && m.damage_ratio < LIMITS.dmg_ratio && m.hits_taken >= 20) {
      const f = comboLocked(m, rw);
      if (f) out.push(f);
    }
    if (enoughRecent && recent.hits >= 20 && recent.hit_pct !== null && recent.hit_pct > LIMITS.passive_hit && recent.hits_per_min !== null && recent.hits_per_min < LIMITS.passive_hpm) {
      const fp = Number(rw.forward_pressure_bonus) || 0;
      const next = {
        forward_pressure_bonus: round2(Math.min(2, Math.max(fp + 0.15, fp * 1.3))),
        combo_2_bonus: round2(Math.min(3, (Number(rw.combo_2_bonus) || 0) + 0.2)),
        combo_3_bonus: round2(Math.min(3, (Number(rw.combo_3_bonus) || 0) + 0.25)),
        combo_4_bonus: round2(Math.min(4, (Number(rw.combo_4_bonus) || 0) + 0.3)),
      };
      const grows = Object.entries(next).some(([k, v]) => v > (Number(rw[k]) || 0));
      out.push({
        id: 'too_passive',
        severity: recent.hits_per_min < 10 ? 'high' : 'medium',
        title: 'Too Passive (Low Hits/Min)',
        detail: `Accurate (${recent.hit_pct}% hit) but only ${recent.hits_per_min} hits per minute: the brain waits instead of chaining hits. Target: 18+ hits/min at 50-75 % hit.`,
        metric: { label: 'Hits per minute', unit: '', before: recent.hits_per_min, target: LIMITS.passive_hpm, better: 'up', max: 30 },
        fix: grows ? { label: `Boost forward pressure ${fp} -> ${next.forward_pressure_bonus} and the combo chain bonuses`, rewards: next } : null,
        applied: grows ? null : 'forward pressure and combo bonuses are at their maximum',
      });
    }
    const p = ctx.pacer || {};
    const arenas = Number(ctx.arenas) || 0;
    const opt = ctx.optimizer || {};
    const jitter = (p.ack_pct !== undefined && p.ack_pct !== null && p.ack_pct < LIMITS.ack) || (p.lag_ms !== undefined && p.lag_ms > LIMITS.lag);
    if (arenas >= 20 && jitter && !opt.enabled) {
      out.push({
        id: 'tick_jitter',
        severity: 'medium',
        title: `Tick jitter at ${arenas} arenas`,
        detail: `Only ${p.ack_pct ?? '--'}% of arenas answer each step (lag ${p.lag_ms ?? '--'} ms): this PC cannot keep ${arenas} arenas in step.`,
        metric: { label: 'Arenas answering each step', unit: '%', before: p.ack_pct ?? null, target: 99, better: 'up', max: 100 },
        fix: { label: 'Enable Auto Arena Optimizer (start at 5 arenas)', auto_optimize: { enabled: true, start: 5 } },
        applied: null,
      });
    }
    const anti = antiOverfit(ctx.gauntlet, ctx.league);
    if (anti) out.push(anti);
    const rb = stabilityRollback(ctx.stability, ctx.stability_cfg);
    if (rb) out.push(rb);
    return out.map((f) => pruneFix(f, ctx));
  }

  summary(ctx = {}) {
    const metrics = this.metrics();
    return { window: this.window, min_engagements: this.min, since: this.since, metrics, recent: this.metrics(RECENT), findings: this.findings(ctx) };
  }
}

const num = (v, fallback = null) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? fallback : Number(v));
const softJump = (v) => round2(Math.max(EMPTY_JUMP_FLOOR, v)); // never harsher than -0.12

/**
 * Low crit conversion, root cause from the jump telemetry:
 *   jump-freeze: empty_jump_penalty <= -0.15 or fewer than 10 empty jumps in the window -> the brain stopped jumping, so soften the
 *     empty-jump cost to -0.04 (never makes it harsher) and pay 2.5 per falling crit;
 *   jumping but swinging early (still rising, or below the charge) -> keep the empty-jump cost gentle (-0.06 at most), make the
 *     Smart Swing Gate wait for 0.92 charge and nudge the falling-crit reward up by 0.5 (max 3.0).
 */
function critConversion(m, rw, cb) {
  const crit = num(rw.falling_crit_bonus, 0);
  const jump = num(rw.empty_jump_penalty, 0);
  const freeze = jump <= LIMITS.harsh_jump || m.empty_jumps < LIMITS.jump_freeze;
  let rewards;
  let settings = null;
  let cause;
  if (freeze) {
    rewards = { empty_jump_penalty: softJump(Math.max(jump, -0.04)), falling_crit_bonus: round2(Math.max(crit, 2.5)) };
    cause = jump <= LIMITS.harsh_jump
      ? `jump-freeze: the empty-jump penalty (${jump}) is so harsh the brain stopped jumping`
      : `jump-freeze: only ${m.empty_jumps} empty jumps in the window, the brain barely jumps`;
  } else {
    rewards = { empty_jump_penalty: softJump(Math.max(jump, -0.06)), falling_crit_bonus: round2(Math.min(3, Math.max(crit, crit + 0.5))) };
    settings = { combat: { min_attack_charge: round2(Math.max(num(cb.min_attack_charge, 0.9), 0.92)) } };
    cause = `the brain jumps (${m.empty_jumps} empty jumps) but swings before the fall` +
      `${m.rising_swings ? ` (${m.rising_swings} swings while still rising` : ' ('}${m.early_pct !== null ? `, ${m.early_pct}% early swings)` : ')'}`;
  }
  const label = freeze
    ? `Soften empty-jump penalty ${jump} -> ${rewards.empty_jump_penalty}, falling crit ${crit} -> ${rewards.falling_crit_bonus}`
    : `Falling crit ${crit} -> ${rewards.falling_crit_bonus}, min attack charge 0.92, gentle empty-jump penalty`;
  return {
    id: 'crit_conversion',
    severity: m.crit_pct < 4 ? 'high' : 'medium',
    title: 'Low Crit Conversion',
    cause: freeze ? 'jump_freeze' : 'early_air_swing',
    detail: `Only ${m.crit_pct}% of landed hits are falling crits. Root cause: ${cause}.`,
    metric: { label: 'Falling crits per hit', unit: '%', before: m.crit_pct, target: Math.max(LIMITS.crit + 5, Math.round(m.crit_pct + 8)), better: 'up', max: 100 },
    fix: { label, rewards, ...(settings ? { settings } : {}) },
    applied: 'the crit rewards and the swing gate already match this diagnosis: give it a few rollouts',
  };
}

/**
 * Low HIT %, root cause from why the swings miss: Smart Swing Gate on + missed_swing_penalty -0.18 always, plus the fix for the
 * dominant miss: off-cone (aim drift), out of reach (reach clipping) or clicks into the enemy's hurtTime immunity (spam).
 */
function lowHitPct(recent, rw, cb) {
  const miss = num(rw.missed_swing_penalty, -0.18);
  const nextMiss = Math.min(-0.18, miss);
  const rewards = { missed_swing_penalty: nextMiss };
  const early = num(rw.early_swing_penalty, null);
  if (!(miss <= -0.18) && !(early !== null && early < nextMiss)) rewards.early_swing_penalty = round2(Math.max(-2, nextMiss - 0.1)); // spam-clicking keeps costing more than a miss
  const combat = { smart_swing_gate: true };
  const causes = [
    ['aim_drift', recent.off_cone_misses, 'aim drift: clicks with the crosshair off the hitbox'],
    ['reach_clipping', recent.out_of_reach_misses, 'reach clipping: clicks from just out of reach'],
    ['hurt_time_spam', recent.immune_clicks, "hurtTime spam: clicks into the enemy's hit immunity"],
  ].sort((x, y) => y[1] - x[1]);
  const [cause, count, text] = causes[0];
  if (count > 0) {
    if (cause === 'aim_drift') {
      combat.swing_aim_cone_deg = 20;
      rewards.crosshair_lock_per_tick = round2(Math.max(num(rw.crosshair_lock_per_tick, 0), 0.06));
    } else if (cause === 'reach_clipping') {
      combat.max_swing_reach = 3.15;
      rewards.spacing_max = 2.8; // "ideal distance (farthest)"
      if (num(rw.spacing_min, 2.35) > 2.8) rewards.spacing_min = 2.35;
    } else {
      rewards.w_tap_combo_bonus = round2(Math.max(num(rw.w_tap_combo_bonus, 0), 1.65));
    }
  }
  const root = count > 0
    ? `${text} (${recent.off_cone_misses} off-cone, ${recent.out_of_reach_misses} out of reach, ${recent.immune_clicks} into hurtTime)`
    : 'no single miss type dominates';
  return {
    id: 'low_hit_pct',
    severity: recent.hit_pct < 15 ? 'high' : 'medium',
    title: 'Excessive Out-of-Range Swings (Low Hit %)',
    cause: count > 0 ? cause : 'mixed',
    detail: `Only ${recent.hit_pct}% of swings landed in the last ${recent.engagements} rounds (${recent.hits} / ${recent.swings}). Root cause: ${root}.`,
    metric: { label: 'Hit %', unit: '%', before: recent.hit_pct, target: 50, better: 'up', max: 100 },
    fix: { label: count > 0 ? `Smart Swing Gate + missed-swing penalty -0.18, fix the ${cause.replace(/_/g, ' ')}` : 'Enable Smart Swing Gate + missed-swing penalty -0.18', rewards, settings: { combat } },
    applied: 'Smart Swing Gate, missed_swing_penalty and the miss-specific values already match this diagnosis: give it a few rollouts',
  };
}

/** Combo-locked (damage ratio < 0.75): few jump-resets -> jump-reset + strafe rewards; backing off -> softer damage cost + pressure. */
function comboLocked(m, rw) {
  const lowReset = m.jump_reset_pct !== null && m.jump_reset_pct < LIMITS.jump_reset;
  const retreats = m.retreat_pct !== null && m.retreat_pct >= LIMITS.retreat;
  if (!lowReset && !retreats) return null;
  const rewards = {};
  const why = [];
  if (lowReset) {
    rewards.jump_reset_bonus = round2(Math.max(num(rw.jump_reset_bonus, 0), 1.15));
    rewards.strafe_switch_bonus = round2(Math.max(num(rw.strafe_switch_bonus, 0), 0.09));
    why.push(`only ${m.jump_reset_pct}% of hits taken are jump-reset`);
  }
  if (retreats) {
    rewards.damage_taken = round2(Math.max(num(rw.damage_taken, -0.8), -0.4)); // "taking damage penalty": a softer cost stops the flinch
    rewards.forward_pressure_bonus = round2(Math.max(num(rw.forward_pressure_bonus, 0), 0.75));
    why.push(`it backs off ${m.retreat_pct}% of the time after a hit`);
  }
  return {
    id: 'combo_locked',
    severity: m.damage_ratio < 0.5 ? 'high' : 'medium',
    title: 'Combo-Locked (Low Damage Ratio)',
    cause: lowReset && retreats ? 'both' : lowReset ? 'low_jump_reset' : 'retreating',
    detail: `The brain deals ${m.damage_ratio}x the damage it takes. Root cause: ${why.join(' and ')}.`,
    metric: { label: 'Damage dealt / taken', unit: 'x', before: m.damage_ratio, target: 1, better: 'up', max: 2 },
    fix: { label: lowReset ? 'Reward jump-resets and strafe switches' : 'Softer damage cost, keep forward pressure', rewards },
    applied: 'the jump-reset / pressure rewards already match this diagnosis: give it a few rollouts',
  };
}

const sameValue = (a, b) => {
  const x = Number(a);
  const y = Number(b);
  if (typeof a !== 'boolean' && typeof b !== 'boolean' && Number.isFinite(x) && Number.isFinite(y) && a !== null && b !== null) return Math.abs(x - y) < EPS;
  return a === b;
};

/**
 * No-op guard: drops every fix value that is already set (rewards: ctx.rewards, settings: the ctx section, e.g. ctx.combat) and
 * removes the fix when nothing is left, so the dashboard never offers "5 -> 5". A finding without a fix keeps its `applied` note.
 */
function pruneFix(f, ctx = {}) {
  if (!f || !f.fix || f.fix.auto_optimize) return f;
  const rw = ctx.rewards || {};
  const sections = { combat: ctx.combat || {}, league: ctx.league || {}, stability: ctx.stability_cfg || {} };
  const fix = { ...f.fix };
  if (fix.rewards) {
    fix.rewards = Object.fromEntries(Object.entries(fix.rewards).filter(([k, v]) => !sameValue(rw[k], v)));
    if (!Object.keys(fix.rewards).length) delete fix.rewards;
  }
  if (fix.settings) {
    const out = {};
    for (const [sec, vals] of Object.entries(fix.settings)) {
      const cur = sections[sec] || {};
      const kept = Object.fromEntries(Object.entries(vals || {}).filter(([k, v]) => !(k in cur) || !sameValue(cur[k], v)));
      if (Object.keys(kept).length) out[sec] = kept;
    }
    if (Object.keys(out).length) fix.settings = out;
    else delete fix.settings;
  }
  if (!fix.rewards && !fix.settings) return { ...f, fix: null, applied: f.applied || 'already applied' };
  return { ...f, fix, applied: null };
}

/**
 * Anti-Overfit Warning: self-play Elo rose by more than 150 between the two latest Pro Gauntlet runs while their win % fell by
 * more than 10 points: the brain is learning to beat itself, not real fighters. The 1-click fix raises the Pro League
 * archetype sampling share (league.archetype_share, config/settings.json) so more rounds are played against the scripted pros.
 * history: metadata.json gauntlet_history of the active brain (newest last); league: the league settings.
 */
function antiOverfit(history, league = {}) {
  const cards = (Array.isArray(history) ? history : []).filter((c) => c && Number.isFinite(Number(c.elo)) && Number.isFinite(Number(c.win_pct)));
  if (cards.length < 2) return null;
  const [a, b] = cards.slice(-2);
  const elo = round2(Number(b.elo) - Number(a.elo));
  const drop = round2(Number(a.win_pct) - Number(b.win_pct));
  if (!(elo > LIMITS.overfit_elo && drop > LIMITS.overfit_drop)) return null;
  const cur = Number((league || {}).archetype_share ?? 0.35);
  const next = round2(Math.min(0.6, Math.max(cur + 0.15, cur * 1.4)));
  return {
    id: 'anti_overfit',
    severity: 'high',
    title: 'Anti-Overfit Warning',
    detail: `Self-play Elo rose ${elo} (${Math.round(a.elo)} -> ${Math.round(b.elo)}) but the Pro Gauntlet win % fell ${drop} points (${a.win_pct}% -> ${b.win_pct}%): the brain is overfitting to its own self-play.`,
    metric: { label: 'Pro Gauntlet win %', unit: '%', before: Number(b.win_pct), target: Number(a.win_pct), better: 'up', max: 100 },
    fix: next > cur ? { label: `Boost Pro League archetype sampling ${cur} -> ${next}`, settings: { league: { archetype_share: next } } } : null,
    applied: next > cur ? null : 'league.archetype_share is already at its maximum (0.6)',
  };
}

/**
 * Stability rollback (rl/stability.py): the newest fixed-seed benchmark regressed against models/<brain>/last_good/, so the
 * trainer already restored last_good's weights + optimizer and cut the learning rate x0.75. Shown until a later benchmark
 * passes. Two or more rollbacks in a row: the 1-click fix raises the pinned pro sparring share (stability.archetype_share).
 * stab: {state, rollbacks, benchmarks} from Models.stability(active brain); cfg: the stability settings.
 */
function stabilityRollback(stab, cfg = {}) {
  if (!stab || !Array.isArray(stab.benchmarks) || !stab.benchmarks.length) return null;
  const bench = stab.benchmarks;
  if (bench[bench.length - 1].verdict !== 'rollback') return null;
  let streak = 0;
  for (let k = bench.length - 1; k >= 0 && bench[k].verdict === 'rollback'; k--) streak++;
  const last = (stab.rollbacks || [])[stab.rollbacks.length - 1] || {};
  const reasons = (last.reasons || bench[bench.length - 1].reasons || []).join(', ') || 'benchmark regression';
  const scale = Number((stab.state || {}).lr_scale ?? last.lr_scale ?? 1);
  const share = Number((cfg || {}).archetype_share ?? 0.25);
  const next = round2(Math.min(0.5, share + 0.1));
  return {
    id: 'stability_rollback',
    severity: streak >= 2 ? 'high' : 'medium',
    title: streak >= 2 ? `Stability Rollback x${streak}` : 'Stability Rollback',
    detail: `The fixed-seed benchmark regressed (${reasons}): weights and optimizer were rolled back to last_good` +
      `${last.restored_steps ? ` (${Math.round(last.restored_steps / 1000)}k steps)` : ''} and the learning rate scaled to x${round2(scale)}.`,
    fix: streak >= 2 && next > share ? { label: `More pinned pro sparring arenas ${share} -> ${next}`, settings: { stability: { archetype_share: next } } } : null,
    applied: streak >= 2 ? null : 'Rolled back automatically: training continues from last_good with a lower learning rate',
  };
}

// ---- Tale of the Tape: one-line root cause per fighter after a 1v1 Match ------------------------------------------------
// tapeDiagnosis(row, ctx): row = a Tale of the Tape side (bot/tape.js card().sides[i]); ctx = {rewards (current), combat (current
// flat {'combat.x': v}), best: {rewards, combat} (Best Optimization), poisoned ([POISON_RULES hits])}. Returns
// {code, text, keys, fix} or null when nothing stands out. `fix` is only set when a tuning MISMATCH explains it (a current value
// that differs from Best Optimization on the keys behind that cause): {label, rewards?, settings?} restoring the Best values.
const TAPE_KEYS = {
  reward_stall: [],
  off_cone_close: ['combat.swing_aim_cone_deg', 'facing_away_angle_deg'],
  off_cone: ['combat.swing_aim_cone_deg', 'crosshair_lock_per_tick'],
  out_of_reach: ['combat.max_swing_reach', 'spacing_max'],
  charge_hold: ['combat.min_attack_charge'],
  hurt_time: ['missed_swing_penalty', 'w_tap_combo_bonus'],
  missing: ['combat.swing_aim_cone_deg', 'combat.max_swing_reach', 'missed_swing_penalty'],
  passive: ['empty_jump_penalty', 'passive_stall_per_s', 'forward_pressure_bonus'],
};

function mismatchFix(keys, ctx, label) {
  const rewards = {};
  const settings = {};
  for (const k of keys) {
    if (k.startsWith('combat.')) {
      const want = ((ctx.best || {}).combat || {})[k];
      const have = (ctx.combat || {})[k];
      if (want === undefined || sameValue(have, want)) continue;
      settings.combat = { ...(settings.combat || {}), [k.slice(7)]: want };
    } else {
      const want = ((ctx.best || {}).rewards || {})[k];
      const have = (ctx.rewards || {})[k];
      if (want === undefined || sameValue(have, want)) continue;
      rewards[k] = want;
    }
  }
  const fix = { label };
  if (Object.keys(rewards).length) fix.rewards = rewards;
  if (Object.keys(settings).length) fix.settings = settings;
  return fix.rewards || fix.settings ? fix : null;
}

function tapeDiagnosis(row, ctx = {}) {
  if (!row) return null;
  const swings = row.swings | 0;
  const held = { off: row.held_off_aim | 0, reach: row.held_reach | 0, charge: row.held_charging | 0 };
  const poisoned = Array.isArray(ctx.poisoned) ? ctx.poisoned : [];
  const weak = swings === 0 || (row.hit_pct !== null && row.hit_pct !== undefined && row.hit_pct < LIMITS.low_hit);
  const out = (code, text) => {
    const keys = code === 'reward_stall' ? poisoned.map((p) => p.key) : TAPE_KEYS[code] || [];
    return { code, text, keys, fix: mismatchFix(keys, ctx, 'Restore the Best Optimization values behind it') };
  };
  if (weak && poisoned.length) return out('reward_stall', 'Reward stall: Custom tuning overrides Best Optimization');
  if (swings === 0) {
    const total = held.off + held.reach + held.charge;
    if (!total) return out('passive', '0 swings: the brain never clicked (passive policy)');
    if (held.off >= held.reach && held.off >= held.charge) {
      return (row.close_off_aim | 0) * 2 >= held.off
        ? out('off_cone_close', '0 swings: off-cone close strafe')
        : out('off_cone', '0 swings: crosshair off the hitbox (off-cone)');
    }
    if (held.reach >= held.charge) return out('out_of_reach', '0 swings: never inside swing reach');
    return out('charge_hold', '0 swings: stuck holding for charge');
  }
  if (swings >= 5 && row.hit_pct !== null && row.hit_pct < LIMITS.low_hit) {
    if ((row.immune | 0) * 3 >= swings) return out('hurt_time', 'Low Hit %: swinging into hurtTime');
    return out('missing', 'Low Hit %: swings miss the hitbox');
  }
  return null;
}

module.exports = { tapeDiagnosis, TAPE_KEYS, Coach, antiOverfit, stabilityRollback, pruneFix, critConversion, lowHitPct, comboLocked, EMPTY_JUMP_FLOOR, COACH_LIMITS: LIMITS, COACH_WINDOW: WINDOW, COACH_RECENT: RECENT };
