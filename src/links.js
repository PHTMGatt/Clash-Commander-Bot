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
    // Links an account. One Discord member per account: if someone else already holds the tag, only
    // a verified link (the in-game API token proves who owns it today) moves it; otherwise it is
    // refused. Returns { tag, movedFrom: [discord ids it was taken from] }.
    link(discordId, tag, { verified = false, name = null } = {}) {
      const t = displayTag(tag);
      const others = Object.keys(data).filter((id) => id !== String(discordId) && data[id]?.accounts?.[t]);
      if (others.length && !verified) {
        throw Object.assign(new Error(`${t} is already linked to another member. If it is yours, link it again with your in-game API token (Settings > More Settings > API token) to prove it.`), { status: 400 });
      }
      const u = user(discordId);
      if (!u.accounts[t] && Object.keys(u.accounts).length >= MAX_ACCOUNTS) throw Object.assign(new Error(`You can link up to ${MAX_ACCOUNTS} accounts. /unlink one first.`), { status: 400 });
      for (const id of others) {
        delete data[id].accounts[t];
        if (!Object.keys(data[id].accounts).length) delete data[id];
      }
      const prev = u.accounts[t] || {};
      u.accounts[t] = { ...prev, verified: verified || Boolean(prev.verified), linkedAt: prev.linkedAt || new Date(now()).toISOString(), ...(name ? { name: String(name).slice(0, 32) } : {}) };
      save();
      return { tag: t, movedFrom: others };
    },
    // Remember the in-game name shown in autocomplete (refreshed whenever the bot reads the profile).
    setName(discordId, tag, name) {
      const a = data[discordId]?.accounts?.[displayTag(tag)];
      if (!a || !name || a.name === name) return;
      a.name = String(name).slice(0, 32);
      save();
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
