'use strict';

// 1-click .zip brain transfer: list / download / import / select the checkpoints in models/.
// The 2-checkpoint / 10 MB disk cap (config storage.*) is enforced after every import.

const fs = require('fs');
const path = require('path');
const { ROOT } = require('./config');

const LATEST = 'checkpoint_latest.zip';
const STARTER = 'checkpoint_starter.zip';
const NAME_RE = /^[A-Za-z0-9_.-]{1,80}\.zip$/;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const fail = (status, message) => Object.assign(new Error(message), { status });

class Models {
  constructor(cfg, dir) {
    this.dir = dir || path.join(ROOT, cfg.storage.model_dir);
    this.maxFiles = cfg.storage.max_checkpoints;
    this.maxBytes = cfg.storage.max_total_mb * 1024 * 1024;
  }

  _zips() {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((n) => NAME_RE.test(n) && (n === LATEST || n === STARTER || n.startsWith('checkpoint_')))
      .map((name) => {
        const st = fs.statSync(path.join(this.dir, name));
        return { name, size: st.size, mtime: st.mtimeMs };
      })
      .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
  }

  /** Same pick as rl/checkpoints.py: latest, else newest own save, else the starter brain. */
  activeName(list = this._zips()) {
    if (list.some((m) => m.name === LATEST)) return LATEST;
    const own = list.filter((m) => m.name !== STARTER);
    if (own.length) return own[own.length - 1].name;
    return list.length ? list[list.length - 1].name : null;
  }

  list() {
    const models = this._zips();
    const active = this.activeName(models);
    return {
      models: models.map((m) => ({ ...m, active: m.name === active })).reverse(),
      active,
      max_files: this.maxFiles,
      max_total_mb: this.maxBytes / 1048576,
      max_upload_mb: MAX_UPLOAD_BYTES / 1048576,
    };
  }

  filePath(name) {
    if (!NAME_RE.test(String(name || ''))) throw fail(400, 'not a valid brain file name');
    const file = path.join(this.dir, name);
    if (!fs.existsSync(file)) throw fail(404, `${name} does not exist`);
    return file;
  }

  /** Import a .zip brain as models/checkpoint_<name>.zip, then prune to the disk cap (the new file is kept). */
  importZip(rawName, buf) {
    if (!buf || buf.length < 4 || !buf.subarray(0, 4).equals(ZIP_MAGIC)) throw fail(400, 'that file is not a .zip brain');
    if (buf.length > MAX_UPLOAD_BYTES) throw fail(413, `brain files must be smaller than ${MAX_UPLOAD_BYTES / 1048576} MB`);
    if (buf.length > this.maxBytes) throw fail(413, `that brain is bigger than the ${this.maxBytes / 1048576} MB disk cap (storage.max_total_mb)`);
    let base = path.basename(String(rawName || 'imported')).replace(/\.zip$/i, '').replace(/^checkpoint_/, '');
    base = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'imported';
    if (base === 'latest' || base === 'starter') base += '-1';
    const name = `checkpoint_${base}.zip`;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = path.join(this.dir, `.${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, path.join(this.dir, name));
    return { name, removed: this.prune(name) };
  }

  /** Drop the starter brain first, then the oldest tagged saves, until files and bytes fit the cap. Never `keep`, never latest. */
  prune(keep) {
    const removed = [];
    const victims = () => {
      const l = this._zips().filter((m) => m.name !== keep && m.name !== LATEST);
      return [...l.filter((m) => m.name === STARTER), ...l.filter((m) => m.name !== STARTER)];
    };
    const over = () => {
      const l = this._zips();
      return l.length > this.maxFiles || l.reduce((s, m) => s + m.size, 0) > this.maxBytes;
    };
    while (over()) {
      const v = victims()[0];
      if (!v) break;
      fs.unlinkSync(path.join(this.dir, v.name));
      removed.push(v.name);
    }
    return removed;
  }

  /** Make `name` the brain in use: copy it over checkpoint_latest.zip (what training and fights load). */
  select(name) {
    const src = this.filePath(name);
    if (name !== LATEST) {
      const tmp = path.join(this.dir, `.${LATEST}.${process.pid}.tmp`);
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, path.join(this.dir, LATEST));
      this.prune(LATEST);
    }
    return this.list();
  }
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > limit) return reject(fail(413, `brain files must be smaller than ${limit / 1048576} MB`));
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(fail(413, `brain files must be smaller than ${limit / 1048576} MB`));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = { Models, readRaw, NAME_RE, LATEST, STARTER, MAX_UPLOAD_BYTES };
