// Crash- and power-loss-safe JSON files for a Raspberry Pi SD card.
// Write: temp file -> fsync -> keep the previous good copy as .bak -> rename into place.
// Read: the main file; if it is missing or corrupt (half-written before a power cut), the .bak copy.
// Only public game data is ever stored here: tags, levels, flags. Never tokens.
const fs = require('fs');
const path = require('path');

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); } catch { /* a missing backup is not fatal */ }
  }
  fs.renameSync(tmp, file);
}

function readJsonSafe(file, fallback, { log = console } = {}) {
  for (const candidate of [file, `${file}.bak`]) {
    try {
      const raw = fs.readFileSync(candidate, 'utf8');
      const value = JSON.parse(raw);
      if (candidate !== file) log.warn(`${path.basename(file)} was unreadable; recovered from its backup.`);
      return value;
    } catch (e) {
      if (e.code !== 'ENOENT' && candidate === file) log.warn(`${path.basename(file)} is corrupt (${e.message.slice(0, 60)}); trying the backup.`);
    }
  }
  return typeof fallback === 'function' ? fallback() : fallback;
}

// A small keyed JSON document with lazy, debounced-free writes (each change is saved at once;
// changes are rare: links, calls, baselines).
function createJsonStore(file, fallback = {}, opts = {}) {
  let data = readJsonSafe(file, fallback, opts);
  if (data === null || typeof data !== 'object') data = typeof fallback === 'function' ? fallback() : fallback;
  return {
    get data() { return data; },
    save() { writeJsonAtomic(file, data); },
    replace(next) { data = next; writeJsonAtomic(file, data); },
  };
}

module.exports = { writeJsonAtomic, readJsonSafe, createJsonStore };
