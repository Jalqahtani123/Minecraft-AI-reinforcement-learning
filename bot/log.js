'use strict';

const stamp = () => new Date().toISOString().slice(11, 19);

module.exports = {
  info: (...a) => console.log(`[${stamp()}]`, ...a),
  warn: (...a) => console.warn(`[${stamp()}] WARN`, ...a),
  error: (...a) => console.error(`[${stamp()}] ERROR`, ...a),
};
