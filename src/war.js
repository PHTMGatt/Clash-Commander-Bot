// Pure war logic: remaining attacks, embeds, and which alert thresholds are due.
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR, when, span, headline } = require('./style');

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

// The war state in words a member reads at a glance (the API says inWar, warEnded, ...).
function stateText(war) {
  const end = parseTime(war.endTime), start = parseTime(war.startTime);
  switch (war.state) {
    case 'preparation': case 'PREPARATION': return `**Preparation day.** Battle starts ${start ? when(start.getTime()) : 'soon'}.`;
    case 'inWar': case 'IN_WAR': return `**Battle day.** Ends ${end ? when(end.getTime()) : 'soon'}.`;
    case 'warEnded': case 'WAR_ENDED': return `**War over.** Ended ${end ? when(end.getTime()) : ''}.`.replace(' .', '.');
    default: return '**No war right now.**';
  }
}

const LIVE_STATES = new Set(['preparation', 'inWar', 'warEnded', 'PREPARATION', 'IN_WAR', 'WAR_ENDED']);

function warStatusEmbed(war) {
  // No war: say so and what happens next, instead of "0 remaining · everyone has attacked".
  if (!LIVE_STATES.has(war.state)) {
    return brand(new EmbedBuilder()
      .setTitle(`⚔️ War Status: ${war.clan?.name ?? 'Your Clan'}`)
      .setDescription('**No war right now.** When the next war or CWL round starts, the matchup is posted by itself and alerts follow before it ends.'), 'War Room', { color: COLOR.war });
  }
  const { apm, remaining, total } = remainingAttacks(war);
  const battle = war.state === 'inWar' || war.state === 'IN_WAR';
  return brand(new EmbedBuilder()
    .setTitle(`⚔️ War Status: ${war.clan?.name ?? 'Your Clan'} vs ${war.opponent?.name ?? 'Opponent'}${war.isCwl ? ' (CWL)' : ''}`)
    .setDescription(`${stateText(war)}${battle && total ? '\n**Do now:** use your attacks. Open bases: /calls.' : ''}`)
    .addFields(
      { name: 'Remaining attacks', value: `${total}`, inline: true },
      { name: 'Attacks per member', value: `${apm}`, inline: true },
      { name: 'Who still has attacks', value: listText(remaining, 'left', '✅ Everyone has used all attacks.').slice(0, 1024) }
    ), 'War Room', { color: COLOR.war });
}

function warStatsEmbed(war) {
  const members = war.clan?.members ?? [];
  const { remaining } = remainingAttacks(war);
  const used = members.reduce((s, m) => s + (Array.isArray(m.attacks) ? m.attacks.length : 0), 0);
  return brand(new EmbedBuilder()
    .setTitle(`🧮 War Stats (latest snapshot): ${war.clan?.name ?? 'Your Clan'} vs ${war.opponent?.name ?? 'Opponent'}`)
    .setDescription(stateText(war))
    .addFields(
      { name: 'Clan stars', value: `${war.clan?.stars ?? 0}`, inline: true },
      { name: 'Destruction', value: `${Number(war.clan?.destructionPercentage ?? 0).toFixed(2)}%`, inline: true },
      { name: 'Attacks used', value: `${used}`, inline: true },
      { name: 'Missed attacks', value: listText(remaining, 'missed', '✅ No missed attacks (in snapshot).').slice(0, 1024) }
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
  // Past the end (a clock that runs ahead, or the API still saying inWar for a moment after the
  // end): an alert now would only tell people to attack in a war that is over.
  if (minutesLeft <= 0) return [];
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

// The threshold alert: what (war or CWL round ending), when (the real time left, not the threshold
// that triggered it: a late poll must not say "2h" with 1h 40m left), what to do, then who.
function alertEmbed(war, opts = {}) {
  const now = typeof opts === 'object' && opts.now != null ? opts.now : Date.now();
  const { remaining, total } = remainingAttacks(war);
  const end = parseTime(war.endTime);
  const left = end ? span((end.getTime() - now) / 60000) : '?';
  const what = war.isCwl ? 'CWL round' : 'War';
  return brand(new EmbedBuilder()
    .setTitle(`🚨 ${what} ends in ${left}: ${total} attack${total === 1 ? '' : 's'} left`)
    .setDescription(`${war.clan?.name ?? 'Us'} vs **${war.opponent?.name ?? 'Opponent'}** ends ${end ? when(end.getTime()) : 'soon'}.\n**Do now:** use your attacks. Open bases: /calls.`)
    .addFields({ name: `Still to attack (${remaining.length})`, value: listText(remaining, 'left', '✅ Everyone has attacked.').slice(0, 1024) }), 'War Room', { color: COLOR.war });
}

// The headline of the alert post (what a phone notification shows).
function alertHeadline(war, now = Date.now()) {
  const { remaining, total } = remainingAttacks(war);
  const end = parseTime(war.endTime);
  const left = end ? span((end.getTime() - now) / 60000) : '?';
  return headline(`🚨 ${war.isCwl ? 'CWL round' : 'War'} vs ${war.opponent?.name ?? 'the opponent'} ends in ${left}: ${total} attack${total === 1 ? '' : 's'} left (${remaining.length} member${remaining.length === 1 ? '' : 's'}). Attack now.`);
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
    .setTitle(`⚔️ War Room: ${war.clan?.name ?? 'Clan'} vs ${war.opponent?.name ?? 'Opponent'}${war.isCwl ? ' (CWL)' : ''}`)
    .setDescription(stateText(war))
    .addFields(
      { name: 'Score', value: `${war.clan?.stars ?? 0}★ - ${war.opponent?.stars ?? 0}★`, inline: true },
      { name: 'Destruction', value: `${Number(war.clan?.destructionPercentage ?? 0).toFixed(1)}% - ${Number(war.opponent?.destructionPercentage ?? 0).toFixed(1)}%`, inline: true },
      { name: 'Attacks used', value: `${used} of ${possible}`, inline: true },
    );
  if (!prep) e.addFields({ name: ended ? `Missed attacks (${total})` : `Still to attack (${total})`, value: listText(remaining, ended ? 'missed' : 'left', ended ? '✅ Nobody missed an attack.' : '✅ Everyone has used all attacks.').slice(0, 1024) });
  if (best.length) e.addFields({ name: 'Top attackers', value: best.map((m) => `**${m.name}**: ${m.stars}★ from ${m.n}`).join('\n') });
  return brand(e, 'War Room', { color: COLOR.war });
}

module.exports = { warRoomEmbed, parseTime, relTime, remainingAttacks, warStatusEmbed, warStatsEmbed, warId, alertKey, dueThresholds, alertEmbed, alertHeadline, stateText };
