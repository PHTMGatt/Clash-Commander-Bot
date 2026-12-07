// Role sync for onboarding. The bot may only ever give or take the roles on ALLOWLIST, and only when
// the real role in the server is harmless. Leadership is never granted here: a member's in-game rank
// (leader, co-leader, elder) is deliberately NOT mapped to any Discord role.
const { PermissionFlagsBits: F } = require('discord.js');
const { displayTag } = require('./tags');

const TOWN_HALLS = [10, 11, 12, 13, 14, 15, 16, 17];
const ROLE = { linked: 'Linked', member: 'Clan Member', visitor: 'Visitor', th: (n) => `TH${n}` };
const ALLOWLIST = Object.freeze([ROLE.member, ROLE.visitor, ROLE.linked, ...TOWN_HALLS.map(ROLE.th)]);

// Any of these on a role means it is a leadership or moderation role: the bot refuses to touch it,
// even if it carries an allowlisted name.
const POWER = F.Administrator | F.ManageGuild | F.ManageRoles | F.ManageChannels | F.KickMembers | F.BanMembers
  | F.ManageMessages | F.ManageWebhooks | F.MentionEveryone | F.ManageThreads | F.ManageNicknames
  | F.ModerateMembers | F.ManageEvents | F.ManageGuildExpressions | F.ViewAuditLog | F.MoveMembers | F.MuteMembers | F.DeafenMembers;

const bits = (role) => BigInt(role.permissions?.bitfield ?? role.permissions ?? 0);

// The roles a player should hold. verified = they proved the account is theirs (in-game API token).
// Clan rooms open only for verified members of the home clan; everyone else is a Visitor.
function wantedRoles(player, { clanTag = '', verified = false } = {}) {
  const want = [ROLE.linked];
  if (TOWN_HALLS.includes(player.townHallLevel)) want.push(ROLE.th(player.townHallLevel));
  const home = clanTag ? displayTag(clanTag) : '';
  const inHome = Boolean(home && player.clan?.tag === home);
  want.push(inHome && verified ? ROLE.member : ROLE.visitor);
  return { want, inHome };
}

// Finds an allowlisted role in the server and proves it is safe to hand out.
function safeRole(guild, name) {
  if (!ALLOWLIST.includes(name)) return { refused: `"${name}" is not a role this bot may give` };
  const role = [...guild.roles.cache.values()].find((r) => r.name === name && r.id !== guild.id);
  if (!role) return { refused: `the "${name}" role does not exist in this server yet` };
  if (role.managed) return { refused: `"${name}" belongs to an integration` };
  if (bits(role) & POWER) return { refused: `"${name}" carries moderation or management permissions here` };
  const top = guild.members?.me?.roles?.highest?.position ?? 0;
  if ((role.position ?? 0) >= top) return { refused: `"${name}" is above the bot's own role` };
  return { role };
}

// Gives the wanted roles and takes back only OTHER allowlisted roles the member holds.
// Never reads, adds or removes anything outside the allowlist.
async function syncRoles({ guild, member, want, reason = 'Clash Commander onboarding' }) {
  const added = [], removed = [], refused = [];
  const has = (id) => member.roles.cache.has(id);
  const toAdd = [], toRemove = [];
  for (const name of ALLOWLIST) {
    const s = safeRole(guild, name);
    if (want.includes(name)) {
      if (s.refused) refused.push(s.refused);
      else if (!has(s.role.id)) { toAdd.push(s.role.id); added.push(name); }
    } else if (s.role && has(s.role.id)) { toRemove.push(s.role.id); removed.push(name); }
  }
  if (toAdd.length) await member.roles.add(toAdd, reason);
  if (toRemove.length) await member.roles.remove(toRemove, reason);
  return { added, removed, refused };
}

module.exports = { ALLOWLIST, ROLE, TOWN_HALLS, POWER, wantedRoles, safeRole, syncRoles };
