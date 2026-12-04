// Discord user -> linked Clash accounts, reminder opt-in and upgrade snapshots. One small JSON file
// in DATA_DIR (no tokens, no API keys; only public tags and levels). Atomic writes.
const fs = require('fs');
const path = require('path');
const { displayTag } = require('./tags');

const MAX_ACCOUNTS = 5;

function createLinks(file, { now = () => Date.now() } = {}) {
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { data = {}; }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 1), 'utf8');
    fs.renameSync(`${file}.tmp`, file);
  };
  const user = (id) => (data[id] ??= { accounts: {}, remind: false });

  return {
    link(discordId, tag, { verified = false } = {}) {
      const t = displayTag(tag);
      const u = user(discordId);
      if (!u.accounts[t] && Object.keys(u.accounts).length >= MAX_ACCOUNTS) throw new Error(`You can link up to ${MAX_ACCOUNTS} accounts.`);
      u.accounts[t] = { ...(u.accounts[t] || {}), verified: verified || Boolean(u.accounts[t]?.verified), linkedAt: u.accounts[t]?.linkedAt || new Date(now()).toISOString() };
      save();
      return t;
    },
    unlink(discordId, tag) {
      const t = displayTag(tag);
      const u = data[discordId];
      if (!u?.accounts[t]) return false;
      delete u.accounts[t];
      if (!Object.keys(u.accounts).length) delete data[discordId];
      save();
      return true;
    },
    tags: (discordId) => Object.keys(data[discordId]?.accounts || {}),
    account: (discordId, tag) => data[discordId]?.accounts[displayTag(tag)] || null,
    setRemind(discordId, on) {
      if (!this.tags(discordId).length) throw new Error('Link an account first with /link.');
      user(discordId).remind = Boolean(on);
      save();
    },
    reminderUsers: () => Object.entries(data).filter(([, u]) => u.remind && Object.keys(u.accounts).length).map(([id, u]) => ({ id, tags: Object.keys(u.accounts) })),
    // Stores the new snapshot and returns the previous one (or null).
    swapSnapshot(discordId, tag, snapshot) {
      const a = data[discordId]?.accounts[displayTag(tag)];
      if (!a) throw new Error('That account is not linked to you.');
      const prev = a.snapshot || null;
      a.snapshot = snapshot;
      save();
      return prev;
    },
  };
}

module.exports = { createLinks, MAX_ACCOUNTS };
