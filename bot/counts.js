'use strict';

const MAX_ARENAS = 200;
const MAX_TEAM = 10;

/** Any whole number of parallel arenas from 1 upward (1, 4, 10, 20, 40, ...). */
function validateCount(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > MAX_ARENAS) {
    throw new Error(`arena count must be an integer from 1 to ${MAX_ARENAS}`);
  }
  return v;
}

/** Bots per team: 1 (1v1) up to 10 (10v10). */
function validateTeamSize(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > MAX_TEAM) {
    throw new Error(`team size must be an integer from 1 to ${MAX_TEAM}`);
  }
  return v;
}

module.exports = { validateCount, validateTeamSize, MAX_ARENAS, MAX_TEAM };
