// Pure war logic: remaining attacks, embeds, and which alert thresholds are due.
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR } = require('./style');

function relTime(isoLike) {
  // CoC times look like 20261116T043000.000Z; Date() cannot parse that directly.
  const d = parseTime(isoLike);
  return d ? `<t:${Math.floor(d.getTime() / 1000)}:R>` : 'N/A';
}

function parseTime(value) {
  if (!value) return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(value);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function remainingAttacks(war) {
  // CWL rounds come without attacksPerMember (one attack each); regular wars always send it.
  const apm = war.attacksPerMember ?? 1;
  const remaining = (war.clan?.members ?? [])
    .map((m) => ({ name: m.name, left: Math.max(0, apm - (Array.isArray(m.attacks) ? m.attacks.length : 0)) }))
    .filter((x) => x.left > 0)
    .sort((a, b) => b.left - a.left || a.name.localeCompare(b.name));
  const total = remaining.reduce((s, x) => s + x.left, 0);
  return { apm, remaining, total };
}

function listText(remaining, suffix, empty) {
  if (!remaining.length) return empty;
  return remaining
    .slice(0, 25)
    .map((x) => `• **${x.name}**: ${x.left} ${suffix}`)
    .join('\n');
}

function warStatusEmbed(war) {
  const state = war.state ?? 'UNKNOWN';
  const { apm, remaining, total } = remainingAttacks(war);
  const timing =
    state === 'preparation' || state === 'PREPARATION'
      ? `War starts: ${relTime(war.startTime)}`
      : `War ends: ${relTime(war.endTime)}`;
  return brand(new EmbedBuilder()
    .setTitle(`⚔️ War Status: ${war.clan?.name ?? 'Your Clan'} vs ${war.opponent?.name ?? 'Opponent'}`)
    .setDescription(`**State:** ${state}\n**${timing}**`)
    .addFields(
      { name: 'Remaining attacks', value: `${total}`, inline: true },
      { name: 'Attacks per member', value: `${apm}`, inline: true },
      { name: 'Who still has attacks', value: listText(remaining, 'left', '✅ Everyone has used all attacks.') }
    ), 'War Room', { color: COLOR.war });
}

function warStatsEmbed(war) {
  const members = war.clan?.members ?? [];
  const { remaining } = remainingAttacks(war);
  const used = members.reduce((s, m) => s + (Array.isArray(m.attacks) ? m.attacks.length : 0), 0);
  return brand(new EmbedBuilder()
    .setTitle(`🧮 War Stats (latest snapshot): ${war.clan?.name ?? 'Your Clan'} vs ${war.opponent?.name ?? 'Opponent'}`)
    .setDescription(`**State:** ${war.state ?? 'UNKNOWN'}`)
    .addFields(
      { name: 'Clan stars', value: `${war.clan?.stars ?? 0}`, inline: true },
      { name: 'Destruction', value: `${Number(war.clan?.destructionPercentage ?? 0).toFixed(2)}%`, inline: true },
      { name: 'Attacks used', value: `${used}`, inline: true },
      { name: 'Missed attacks', value: listText(remaining, 'missed', '✅ No missed attacks (in snapshot).') }
    ), 'War Room', { color: COLOR.war, note: 'last saved snapshot' });
}

function warId(clanTag, war) {
  return `${clanTag}_${war.startTime || war.preparationStartTime || 'unknown'}`;
}

// Key stored in `fired` for one threshold of one war.
function alertKey(clanTag, war, threshold) {
  return `${warId(clanTag, war)}:${threshold}`;
}

// Thresholds (minutes) that are due now and not fired yet. Mutates `fired` so each alert is once per war.
function dueThresholds({ war, clanTag, thresholds, fired, now = Date.now() }) {
  if (war.state !== 'inWar' && war.state !== 'IN_WAR') return [];
  const end = parseTime(war.endTime);
  if (!end) return [];
  const minutesLeft = (end.getTime() - now) / 60000;
  if (!remainingAttacks(war).remaining.length) return [];
  const due = [];
  for (const t of thresholds) {
    const key = alertKey(clanTag, war, t);
    if (minutesLeft <= t && !fired.has(key)) {
      fired.add(key);
      due.push(t);
    }
  }
  return due;
}

function alertEmbed(war, threshold) {
  const { remaining } = remainingAttacks(war);
  return brand(new EmbedBuilder()
    .setTitle(`🚨 War Alert: ${Math.round(threshold)}m left`)
    .setDescription(`Time left: ${relTime(war.endTime)}\n\n**Still has attacks:**\n${listText(remaining, 'left', '')}`), 'War Room', { color: COLOR.war });
}

// The War Room board: score, time, attack tracking, who is left and (after the war) who missed.
function warRoomEmbed(war) {
  const ended = war.state === 'warEnded';
  const prep = war.state === 'preparation';
  const { apm, remaining, total } = remainingAttacks(war);
  const members = war.clan?.members ?? [];
  const used = members.reduce((s, m) => s + (Array.isArray(m.attacks) ? m.attacks.length : 0), 0);
  const possible = members.length * apm;
  const best = members.map((m) => ({ name: m.name, stars: (m.attacks || []).reduce((s, a) => s + (a.stars || 0), 0), n: (m.attacks || []).length })).filter((m) => m.n).sort((a, b) => b.stars - a.stars).slice(0, 5);
  const e = new EmbedBuilder()
    .setTitle(`${war.clan?.name ?? 'Clan'} vs ${war.opponent?.name ?? 'Opponent'}`)
    .setDescription(prep ? `**Preparation day.** War starts ${relTime(war.startTime)}` : ended ? `**War over.** Ended ${relTime(war.endTime)}` : `**Battle day.** Ends ${relTime(war.endTime)}`)
    .addFields(
      { name: 'Score', value: `${war.clan?.stars ?? 0}★ - ${war.opponent?.stars ?? 0}★`, inline: true },
      { name: 'Destruction', value: `${Number(war.clan?.destructionPercentage ?? 0).toFixed(1)}% - ${Number(war.opponent?.destructionPercentage ?? 0).toFixed(1)}%`, inline: true },
      { name: 'Attacks used', value: `${used} of ${possible}`, inline: true },
    );
  if (!prep) e.addFields({ name: ended ? `Missed attacks (${total})` : `Still to attack (${total})`, value: listText(remaining, ended ? 'missed' : 'left', ended ? '✅ Nobody missed an attack.' : '✅ Everyone has used all attacks.').slice(0, 1024) });
  if (best.length) e.addFields({ name: 'Top attackers', value: best.map((m) => `**${m.name}**: ${m.stars}★ from ${m.n}`).join('\n') });
  return brand(e, 'War Room', { color: COLOR.war });
}

module.exports = { warRoomEmbed, parseTime, relTime, remainingAttacks, warStatusEmbed, warStatsEmbed, warId, alertKey, dueThresholds, alertEmbed };
