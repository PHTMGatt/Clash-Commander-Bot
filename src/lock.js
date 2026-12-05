// One bot, one copy. Two copies on the same data folder would both post every alert and reminder.
// The running bot holds data/bot.lock (its process id). A second start on the same folder refuses to
// run. A lock left behind by a crash or power cut is detected (that process is gone) and replaced.
// A lock from before the last reboot is always stale, even if its process id is in use again
// (otherwise a power cut could leave the Pi's bot refusing to start).
const fs = require('fs');
const os = require('os');
const path = require('path');

const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  // Linux: the id may have been reused by an unrelated program.
  try { return /node/i.test(fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return true; }
};

const BOOT_SLACK_MS = 120e3; // os.uptime() and the clock can drift a little between reads

function acquireLock(dataDir, { pid = process.pid, isAlive = alive, now = () => Date.now(), bootAt = now() - os.uptime() * 1000 } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'bot.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid, at: new Date(now()).toISOString(), bootAt: Math.round(bootAt) }), { flag: 'wx' });
      return { ok: true, file, release: () => { try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === pid) fs.rmSync(file); } catch { /* already gone */ } } };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let holder = null;
      try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* unreadable: stale */ }
      const sameBoot = holder && (typeof holder.bootAt !== 'number' || Math.abs(holder.bootAt - bootAt) < BOOT_SLACK_MS);
      if (holder && sameBoot && holder.pid !== pid && isAlive(holder.pid)) return { ok: false, file, pid: holder.pid, since: holder.at };
      try { fs.rmSync(file); } catch { /* raced with another start: the retry decides */ }
    }
  }
  return { ok: false, file, pid: null, since: null };
}

module.exports = { acquireLock };
