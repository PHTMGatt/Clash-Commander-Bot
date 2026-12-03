// Which war alerts were already posted, kept in data/alerts_sent.json so a
// restart mid-war doesn't post the same alert again. Keys are
// "<war id>:<minutes>", so old wars' keys are trimmed, newest kept.
const fs = require('fs');

const KEEP = 200;

function loadFired(file) {
  try {
    const keys = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new Set(Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : []);
  } catch {
    return new Set(); // missing or unreadable: start fresh (worst case one repeat alert)
  }
}

function saveFired(file, fired) {
  const keys = [...fired].slice(-KEEP);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keys), 'utf8');
  fs.renameSync(tmp, file);
}

module.exports = { loadFired, saveFired };
