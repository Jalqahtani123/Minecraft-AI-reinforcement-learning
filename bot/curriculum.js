'use strict';

// Manual Curriculum Stage Selector (training control bar `#stage-select` / `#stage-auto` and Control Hub > Brains): jump straight
// to LEARN 1/6-6/6 at any time (no 100 rounds at > 75 % first) and switch automatic promotion (Auto) on or off.
// POST /api/curriculum/stage {stage: 1-6 | "3/6" | stage name | "auto", auto: bool} -> a live {type: 'curriculum'} push to
// rl/train.py (Session.set_curriculum) while training, else remembered for the next Start Training. Auto is saved as
// config/settings.json curriculum.enabled. Pure: the stage list mirrors rl/curriculum.py STAGE_NODE (a test keeps them equal).

const STAGE_IDS = ['standing_dummy', 'strafing_dummy', 'jump_dummy', 'scripted_pvp_bot', 'parallel_selfplay', 'team_selfplay'];
const STAGE_LABELS = {
  standing_dummy: 'Aim (sparring partner)',
  strafing_dummy: 'Tracking (strafing target)',
  jump_dummy: 'Jumping target',
  scripted_pvp_bot: 'Scripted PvP bot',
  parallel_selfplay: '1v1 self-play',
  team_selfplay: 'Team self-play + Pro League',
};

/** 1..6, "3/6", "3", a stage id or "auto" -> {index (1-based) | null}. Throws a readable message. */
function parseStage(value, stages = STAGE_IDS) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim().toLowerCase();
  if (!text || text === 'auto') return null;
  const byName = stages.indexOf(text);
  if (byName >= 0) return byName + 1;
  const n = Number(text.split('/')[0]);
  if (!Number.isInteger(n) || n < 1 || n > stages.length) throw new Error(`stage must be 1-${stages.length} (or 1/${stages.length}-${stages.length}/${stages.length}), a stage name or auto`);
  return n;
}

/** Validates a POST /api/curriculum/stage body: {stage: 1-based index | null, auto: bool | null}. "auto" as the stage = Auto on. */
function parseCurriculumRequest(body = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('expected a JSON object like {"stage": 3, "auto": true}');
  const stage = parseStage(body.stage);
  let auto = null;
  if (body.auto !== undefined && body.auto !== null) {
    if (typeof body.auto !== 'boolean') throw new Error('"auto" must be true or false');
    auto = body.auto;
  }
  if (String(body.stage || '').trim().toLowerCase() === 'auto') auto = true;
  if (stage === null && auto === null) throw new Error('nothing to change: send a stage (1-6) and / or auto (true / false)');
  return { stage, auto };
}

/** The dashboard list: [{index, id, label, short}] ("3/6 Jumping target"). */
function stageList(stages = STAGE_IDS) {
  return stages.map((id, i) => ({ index: i + 1, id, label: STAGE_LABELS[id] || id, short: `${i + 1}/${stages.length}` }));
}

module.exports = { STAGE_IDS, STAGE_LABELS, parseStage, parseCurriculumRequest, stageList };
