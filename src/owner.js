// Who may run sensitive commands. The bot owner is OWNER_IDS (env, comma-separated Discord user ids);
// when that is empty, the owner of the Discord application (read once at startup).
// Server permissions still apply on top: see commands.js.
function parseOwnerIds(raw) {
  return String(raw || '').split(',').map((x) => x.trim()).filter((x) => /^\d{15,21}$/.test(x));
}

function isOwner(config, userId) {
  return Boolean(userId) && (config?.ownerIds || []).includes(String(userId));
}

// Application owner: a user, or the members of a team.
function appOwnerIds(application) {
  const o = application?.owner;
  if (!o) return [];
  if (o.members) return [...o.members.keys()].map(String);
  return o.id ? [String(o.id)] : [];
}

module.exports = { parseOwnerIds, isOwner, appOwnerIds };
