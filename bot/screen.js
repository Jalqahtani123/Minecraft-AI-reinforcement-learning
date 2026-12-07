'use strict';

// Screen Control settings helper. The screen itself is handled in Python (rl/screen_vision.py captures your Minecraft window,
// rl/screen_control.py sends the input): Node does no server lookup and joins no world for Screen Control.

const fs = require('fs');
const path = require('path');

/** Saves screen.require_nameplate in config/settings.json (atomic; other keys untouched). */
function persistRequireNameplate(file, value) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.screen = { ...(data.screen || {}), require_nameplate: !!value };
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

module.exports = { persistRequireNameplate };
