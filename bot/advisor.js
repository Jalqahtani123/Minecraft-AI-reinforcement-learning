'use strict';

// Visual AI Smart Fix Suggestion Advisor: turns a Live AI Combat Coach finding that has a 1-click fix (the bot keeps making the
// same mistake over the recent rounds) into a suggestion card for the dashboard:
//   - an SVG before / after impact graphic (the measured value now and the value the fix aims for: an estimate, not a promise),
//   - the exact parameter diffs (Current -> Suggested),
//   - one plain-English sentence,
//   - `tuning`: the Control Hub > Tuning sliders behind the diffs, so "I'll Change Them Myself" can open and highlight them.
// "Allow & Apply" goes through POST /api/coach/fix (config/rewards.json / config/settings.json only, never a brain file).
// Pure: no I/O. bot/viewer.js adds `suggestions` to GET /api/coach.

const { REWARD_META } = require('./rewards');
const combat = require('./combat');

const WHY = {
  early_swing: 'The bot swings before its weapon is charged, so a stronger spam-click penalty teaches it to wait for full-damage hits.',
  retreat_bias: 'The bot backs off after landing a hit, so a bigger forward-pressure reward keeps it on top of the enemy for the next hit.',
  crit_conversion: 'The bot rarely turns jumps into falling crits, so a bigger crit reward makes jumps count.',
  'crit_conversion:jump_freeze': 'The bot has almost stopped jumping because empty jumps cost too much, so a gentler jump cost and a bigger falling-crit reward bring crit jumps back.',
  'crit_conversion:early_air_swing': 'The bot jumps but swings while still rising, so waiting for 0.92 charge and a bigger falling-crit reward teach it to hit on the way down.',
  low_hit_pct: 'The bot keeps swinging out of reach or off aim, so the Smart Swing Gate and a firmer miss penalty make every swing count.',
  'low_hit_pct:aim_drift': 'Most misses come from the crosshair drifting off the enemy, so a tighter aim cone and a crosshair-lock reward keep the aim on the hitbox.',
  'low_hit_pct:reach_clipping': 'Most misses come from swinging just out of reach, so a 3.15-block gate and a closer ideal distance keep the enemy inside reach.',
  'low_hit_pct:hurt_time_spam': 'Most misses are clicks into the enemy\'s hit immunity, so a bigger W-tap combo reward teaches it to time the next hit instead of spamming.',
  combo_locked: 'The bot takes more damage than it deals, so the fix rewards escaping combos.',
  'combo_locked:low_jump_reset': 'The bot rarely jump-resets the hits it takes, so jump-reset and strafe rewards help it break combos.',
  'combo_locked:retreating': 'The bot backs off after taking damage, so a softer damage cost and forward-pressure reward keep it trading.',
  'combo_locked:both': 'The bot neither jump-resets nor holds its ground, so jump-reset, strafe and pressure rewards help it break combos and trade back.',
  too_passive: 'The bot is accurate but waits too long between hits, so pressure and combo rewards push it to chain hits.',
  tick_jitter: 'This PC cannot keep every arena in step, so the Auto Arena Optimizer runs only as many arenas as stay smooth.',
  anti_overfit: 'The brain is beating its own copies but losing to the scripted pros, so more pro rounds keep it honest.',
  stability_rollback: 'Training keeps regressing on the fixed benchmark, so more pinned pro sparring arenas steady it.',
};

const round2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const getPath = (obj, parts) => parts.reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), obj);
const EPS = 1e-6;

/** True when a diff would not change anything (numbers within 1e-6, or the same value): such a row is never shown ("5 -> 5"). */
function isNoop(current, suggested) {
  if (current === null || current === undefined) return false;
  const a = Number(current);
  const b = Number(suggested);
  if (typeof current !== 'boolean' && typeof suggested !== 'boolean' && Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) < EPS;
  return JSON.stringify(current) === JSON.stringify(suggested);
}

/** [{key, label, current, suggested, kind: 'reward'|'setting', tuning: slider key or null}] of one fix. */
function fixDiffs(fix, ctx = {}) {
  const out = [];
  if (!fix) return out;
  const rw = ctx.rewards || {};
  for (const [k, v] of Object.entries(fix.rewards || {})) {
    const meta = REWARD_META[k];
    out.push({ key: k, label: meta ? meta.label : k, current: rw[k] === undefined ? null : rw[k], suggested: v, kind: 'reward', tuning: meta ? k : null });
  }
  const sections = { combat: ctx.combat || {}, league: ctx.league || {}, stability: ctx.stability_cfg || {} };
  for (const [section, values] of Object.entries(fix.settings || {})) {
    for (const [k, v] of Object.entries(values || {})) {
      const path = `${section}.${k}`;
      const spec = combat.SPEC[path];
      const cur = getPath(sections, [section, k]);
      out.push({ key: path, label: spec ? spec.label : path, current: cur === undefined ? null : cur, suggested: v, kind: 'setting', tuning: spec ? path : null });
    }
  }
  if (fix.auto_optimize) {
    out.push({ key: 'auto_optimize.enabled', label: 'Auto Arena Optimizer', current: !!(ctx.optimizer && ctx.optimizer.enabled), suggested: true, kind: 'setting', tuning: null });
  }
  return out.filter((d) => !isNoop(d.current, d.suggested));
}

const fmt = (v, unit = '') => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '--' : `${round2(v)}${unit}`);
const escXml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

/** Inline SVG (string): two bars, the measured value now and the value the fix aims for, with an arrow between them. */
function impactSvg(metric) {
  const W = 300;
  const H = 120;
  if (!metric) return `<svg class="adv-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="No measurement"></svg>`;
  const before = Number(metric.before);
  const after = Number(metric.target);
  const top = Math.max(1, Number(metric.max) || 0, Number.isFinite(before) ? before : 0, Number.isFinite(after) ? after : 0) * 1.15;
  const barH = (v) => (Number.isFinite(v) ? Math.max(2, Math.round((v / top) * 70)) : 2);
  const good = metric.better === 'down' ? after <= before : after >= before;
  const unit = metric.unit || '';
  const bar = (x, v, cls, label) => {
    const h = barH(v);
    return `<rect class="${cls}" x="${x}" y="${92 - h}" width="64" height="${h}" rx="4"/>` +
      `<text class="adv-v" x="${x + 32}" y="${86 - h}" text-anchor="middle">${escXml(fmt(v, unit))}</text>` +
      `<text class="adv-l" x="${x + 32}" y="108" text-anchor="middle">${escXml(label)}</text>`;
  };
  return `<svg class="adv-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escXml(`${metric.label}: ${fmt(before, unit)} now, aim ${fmt(after, unit)} after the fix`)}">` +
    `<text class="adv-t" x="${W / 2}" y="12" text-anchor="middle">${escXml(metric.label)}</text>` +
    `<line class="adv-axis" x1="30" y1="92" x2="${W - 30}" y2="92"/>` +
    bar(50, before, 'adv-before', 'Now') +
    `<path class="adv-arrow ${good ? 'good' : 'bad'}" d="M128 56 H168 M160 48 L170 56 L160 64"/>` +
    bar(186, after, `adv-after ${good ? 'good' : 'bad'}`, 'Aim (estimate)') +
    '</svg>';
}

/** One suggestion per coach finding that has a fix. */
function suggestions(findings, ctx = {}) {
  return (findings || []).filter((f) => f && f.fix).map((f) => {
    const diffs = fixDiffs(f.fix, ctx);
    if (!diffs.length) return null; // nothing would change: no suggestion, no modal
    return {
      id: f.id,
      title: f.title,
      severity: f.severity,
      cause: f.cause || null,
      sentence: WHY[`${f.id}:${f.cause}`] || WHY[f.id] || f.detail,
      detail: f.detail,
      label: f.fix.label,
      diffs,
      tuning: diffs.map((d) => d.tuning).filter(Boolean),
      metric: f.metric || null,
      svg: impactSvg(f.metric || null),
    };
  }).filter(Boolean);
}

module.exports = { suggestions, fixDiffs, impactSvg, isNoop, ADVISOR_WHY: WHY };
