// Discord user -> linked Clash accounts, reminder opt-in and upgrade snapshots. One small JSON file
// in DATA_DIR (no tokens, no API keys; only public tags and levels). Atomic writes.
const { displayTag } = require('./tags');
const { readJsonSafe, writeJsonAtomic } = require('./store');

const MAX_ACCOUNTS = 5;

function createLinks(file, { now = () => Date.now() } = {}) {
  let data = readJsonSafe(file, {});
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  const save = () => writeJsonAtomic(file, data);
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
    // Every linked account (for trackers such as Clan Games): [{ id, tag }].
    allAccounts: () => Object.entries(data).flatMap(([id, u]) => Object.keys(u.accounts || {}).map((tag) => ({ id, tag }))),
    // Which Discord user linked this tag (first match), for the base-call board.
    ownerOf: (tag) => {
      const t = displayTag(tag);
      return Object.entries(data).find(([, u]) => u.accounts?.[t])?.[0] || null;
    },
    // A member's own call name (manual input; never used for anything but display).
    setCallName(discordId, name) { user(discordId).callName = String(name || '').slice(0, 32) || null; save(); },
    callName: (discordId) => data[discordId]?.callName || null,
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
