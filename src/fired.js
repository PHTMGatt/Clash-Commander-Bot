// Which war alerts were already posted, kept in data/alerts_sent.json so a
// restart mid-war doesn't post the same alert again. Keys are
// "<war id>:<minutes>", so old wars' keys are trimmed, newest kept.
const { readJsonSafe, writeJsonAtomic } = require('./store');

const KEEP = 2000; // small keys; enough for many linked accounts × thresholds

function loadFired(file) {
  // Missing or unreadable (and no backup): start fresh (worst case one repeat alert).
  const keys = readJsonSafe(file, []);
  return new Set(Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : []);
}

function saveFired(file, fired) {
  writeJsonAtomic(file, [...fired].slice(-KEEP));
}

module.exports = { loadFired, saveFired };
