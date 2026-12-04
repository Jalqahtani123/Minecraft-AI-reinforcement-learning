'use strict';

const MAX_ARENAS = 200;

/** Any whole number of parallel arenas from 1 upward (1, 4, 10, 20, 40, ...). */
function validateCount(n) {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 1 || v > MAX_ARENAS) {
    throw new Error(`arena count must be an integer from 1 to ${MAX_ARENAS}`);
  }
  return v;
}

module.exports = { validateCount, MAX_ARENAS };
