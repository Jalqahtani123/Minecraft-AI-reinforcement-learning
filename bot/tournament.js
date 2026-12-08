'use strict';
// 8-Brain Round-Robin Tournament Bracket (Node side): the participant options for the dashboard and the request check.
// The tournament itself runs in Python (rl/tournament.py, mode "tournament"): deterministic, inference only.
//   GET  /api/tournament            {options: [{id, label, kind}], live: info.tournament}
//   POST /api/tournament/start      {participants: [2-8 ids], rounds_per_pair?}
// Participant ids: "<brain>", "<brain>@best_peak", "arch:<Archetype>", "standing_dummy", "random".

const fs = require('fs');
const path = require('path');
const { ARCHETYPES, ARCHETYPE_IDS } = require('./archetypes');

const MAX = 8;
const PEAK = '@best_peak';
const BASELINES = ['standing_dummy', 'random'];

/** Everything that can enter: saved brains, their best_peak snapshots, the 8 pro archetypes and the baselines. */
function tournamentOptions(models) {
  const out = [];
  for (const name of models.names()) {
    out.push({ id: name, label: name, kind: 'brain' });
    if (fs.existsSync(path.join(models.dir, name, 'best_peak', 'weights.pt'))) out.push({ id: `${name}${PEAK}`, label: `${name} (best_peak)`, kind: 'peak' });
  }
  for (const a of ARCHETYPES) out.push({ id: `arch:${a.id}`, label: a.label || a.name || a.id, kind: 'archetype' });
  for (const b of BASELINES) out.push({ id: b, label: b, kind: 'baseline' });
  return out;
}

/** Clean, de-duplicated participants (2-8, each one an option). Throws {status: 400} with a plain message. */
function validateParticipants(list, models) {
  const fail = (m) => Object.assign(new Error(m), { status: 400 });
  const ids = [...new Set((Array.isArray(list) ? list : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (ids.length < 2 || ids.length > MAX) throw fail(`Pick 2-${MAX} participants for the tournament (${ids.length} picked).`);
  const ok = new Set(tournamentOptions(models).map((o) => o.id));
  for (const id of ids) {
    if (id.startsWith('arch:') && !ARCHETYPE_IDS.includes(id.slice(5))) throw fail(`Unknown archetype "${id.slice(5)}".`);
    if (!ok.has(id)) throw fail(`"${id}" is not a saved brain, a best_peak snapshot, an archetype or a baseline.`);
  }
  return ids;
}

module.exports = { tournamentOptions, validateParticipants, TOURNAMENT_MAX: MAX };
