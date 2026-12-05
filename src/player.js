// Clan-agnostic player companion: profile, upgrade progress and "my war". Pure functions, no Discord calls.
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR } = require('./style');
const { parseTime } = require('./war');

const homeOnly = (list = []) => list.filter((x) => (x.village || 'home') === 'home');

function playerEmbed(p) {
  const heroes = homeOnly(p.heroes).map((h) => `${h.name} ${h.level}/${h.maxLevel}`).join(' · ') || 'None yet';
  const e = new EmbedBuilder()
    .setTitle(`${p.name} (${p.tag})`)
    .setDescription(p.clan ? `${p.role ? roleName(p.role) + ' of ' : ''}**${p.clan.name}** (${p.clan.tag})` : 'Not in a clan')
    .addFields(
      { name: 'Town Hall', value: String(p.townHallLevel ?? '?'), inline: true },
      { name: 'Trophies', value: `${p.trophies ?? 0} (best ${p.bestTrophies ?? 0})`, inline: true },
      { name: 'War stars', value: String(p.warStars ?? 0), inline: true },
      { name: 'War preference', value: p.warPreference === 'in' ? 'In' : p.warPreference === 'out' ? 'Out' : 'Unknown', inline: true },
      { name: 'Donations (season)', value: `${p.donations ?? 0} given / ${p.donationsReceived ?? 0} received`, inline: true },
      { name: 'Heroes', value: heroes.slice(0, 1024) },
    );
  return brand(e, 'Profile', { color: COLOR.gold });
}

function roleName(role) {
  return { leader: 'Leader', coLeader: 'Co-leader', admin: 'Elder', member: 'Member' }[role] || 'Member';
}

// What we keep between checks: home-village levels only.
function snapshotOf(p, now = Date.now()) {
  const pick = (list) => Object.fromEntries(homeOnly(list).map((x) => [x.name, x.level]));
  return { at: new Date(now).toISOString(), th: p.townHallLevel ?? 0, heroes: pick(p.heroes), troops: pick(p.troops), spells: pick(p.spells), equipment: Object.fromEntries((p.heroEquipment || []).map((x) => [x.name, x.level])) };
}

// Everything that went up since the last snapshot, biggest groups first.
function progressSince(prev, next) {
  if (!prev) return null;
  const ups = [];
  if (next.th > prev.th) ups.push(`Town Hall ${prev.th} → ${next.th}`);
  for (const group of ['heroes', 'equipment', 'troops', 'spells']) {
    for (const [name, lvl] of Object.entries(next[group] || {})) {
      const was = prev[group]?.[name];
      if (was === undefined) ups.push(`${name}: unlocked (level ${lvl})`);
      else if (lvl > was) ups.push(`${name} ${was} → ${lvl}`);
    }
  }
  return ups;
}

// The player's own view of a war: attacks used and left, stars, time to end. Works for any clan.
function myWarLine(war, playerTag, now = Date.now()) {
  if (!war || !['inWar', 'preparation', 'warEnded'].includes(war.state)) return null;
  const me = [...(war.clan?.members || []), ...(war.opponent?.members || [])].find((m) => m.tag === playerTag);
  if (!me) return { inWar: false };
  const apm = war.attacksPerMember ?? 1;
  const attacks = Array.isArray(me.attacks) ? me.attacks : [];
  const end = parseTime(war.endTime);
  return {
    inWar: true,
    state: war.state,
    left: Math.max(0, apm - attacks.length),
    apm,
    stars: attacks.reduce((s, a) => s + (a.stars || 0), 0),
    destruction: attacks.length ? Math.round(attacks.reduce((s, a) => s + (a.destructionPercentage || 0), 0) / attacks.length) : 0,
    minutesLeft: end ? Math.round((end.getTime() - now) / 60000) : null,
    mapPosition: me.mapPosition,
  };
}

module.exports = { playerEmbed, snapshotOf, progressSince, myWarLine, roleName };
