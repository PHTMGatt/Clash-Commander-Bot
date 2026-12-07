// Health without an HTTP port (less memory, nothing exposed): the bot writes a heartbeat file each
// poll; `node src/health.js` exits 0 if it is fresh and the bot is connected to Discord, 1 otherwise.
// Used by systemd and Docker.
//
// The heartbeat says three things:
//   at       when the poll loop last finished a pass (a stuck loop goes stale)
//   gateway  whether the Discord connection was up, and since when it has been down
//   api      "ok" or "down" (Clash API maintenance, refused key/IP, no network): reported, never
//            fatal, because restarting the bot cannot fix the game or the network
const fs = require('fs');
const path = require('path');

const file = (dataDir) => path.join(dataDir, 'heartbeat.json');
const GATEWAY_GRACE_S = 10 * 60; // discord.js reconnects on its own; longer than this is not normal

function writeHeartbeat(dataDir, now = Date.now(), { gateway = null, api = null } = {}) {
  try {
    const mem = process.memoryUsage();
    const hb = { at: new Date(now).toISOString(), rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576) };
    if (gateway) hb.gateway = { up: Boolean(gateway.up), downSince: gateway.downSince ? new Date(gateway.downSince).toISOString() : null };
    if (api) hb.api = api;
    // temp + rename: the checker never reads a half-written file. No fsync: this is rewritten every
    // poll and losing one to a power cut is harmless (spares the SD card).
    const tmp = `${file(dataDir)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(hb));
    fs.renameSync(tmp, file(dataDir));
  } catch { /* health is best effort; never crash the bot */ }
}

function checkHealth(dataDir, { maxAgeSeconds, now = Date.now(), gatewayGraceSeconds = GATEWAY_GRACE_S }) {
  let hb;
  try {
    hb = JSON.parse(fs.readFileSync(file(dataDir), 'utf8'));
  } catch {
    return { ok: false, reason: 'no heartbeat yet (bot not running, or not past its first poll)', ageSeconds: null, rssMb: null };
  }
  const age = Math.round((now - Date.parse(hb.at)) / 1000);
  const out = { ok: true, reason: 'ok', ageSeconds: age, rssMb: hb.rssMb ?? null, heapMb: hb.heapMb ?? null, api: hb.api ?? 'unknown', gateway: hb.gateway ? (hb.gateway.up ? 'up' : 'down') : 'unknown' };
  if (!(age <= maxAgeSeconds)) return { ...out, ok: false, reason: `heartbeat is ${age}s old (limit ${maxAgeSeconds}s): the poll loop is stuck or the bot is down` };
  if (hb.gateway && !hb.gateway.up && hb.gateway.downSince) {
    const down = Math.round((now - Date.parse(hb.gateway.downSince)) / 1000);
    if (down > gatewayGraceSeconds) return { ...out, ok: false, reason: `Discord connection down for ${down}s` };
  }
  return out;
}

if (require.main === module) {
  const { load } = require('./config');
  const config = load();
  const r = checkHealth(config.dataDir, { maxAgeSeconds: config.pollSeconds * 3 + 60 });
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
}

module.exports = { writeHeartbeat, checkHealth, GATEWAY_GRACE_S };
