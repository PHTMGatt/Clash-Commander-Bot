// Health without an HTTP port (less memory, nothing exposed): the bot writes a heartbeat file each
// poll; `node src/health.js` exits 0 if it is fresh, 1 if stale or missing. Used by systemd and Docker.
const fs = require('fs');
const path = require('path');

const file = (dataDir) => path.join(dataDir, 'heartbeat.json');

function writeHeartbeat(dataDir, now = Date.now()) {
  try {
    fs.writeFileSync(file(dataDir), JSON.stringify({ at: new Date(now).toISOString(), rssMb: Math.round(process.memoryUsage().rss / 1048576) }));
  } catch { /* health is best effort; never crash the bot */ }
}

function checkHealth(dataDir, { maxAgeSeconds, now = Date.now() }) {
  try {
    const hb = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
    const age = (now - Date.parse(hb.at)) / 1000;
    return { ok: age <= maxAgeSeconds, ageSeconds: Math.round(age), rssMb: hb.rssMb };
  } catch {
    return { ok: false, ageSeconds: null, rssMb: null };
  }
}

if (require.main === module) {
  const { load } = require('./config');
  const config = load();
  const r = checkHealth(config.dataDir, { maxAgeSeconds: config.pollSeconds * 3 + 60 });
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}

module.exports = { writeHeartbeat, checkHealth };
