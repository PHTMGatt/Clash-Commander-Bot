// Clan War League for the whole clan: standings, today's matchups and the clan's performers.
// Everything is computed from the official league group and its wars (auto, Clash API).
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR } = require('./style');
const { relTime } = require('./war');

const realTags = (round) => (round.warTags || []).filter((t) => t && t !== '#0');

// Every war of every started round: [{ round, war }]. Up to 7 rounds x 4 wars, cached by the client.
async function leagueWars({ coc, group }) {
  const out = [];
  const rounds = (group.rounds || []).filter((r) => realTags(r).length);
  for (let i = 0; i < rounds.length; i += 1) {
    for (const tag of realTags(rounds[i])) out.push({ round: i + 1, war: await coc.cwlWar(tag) });
  }
  return out;
}

// League table: stars (plus 10 per win, as the game counts it), then destruction.
function standings(group, wars) {
  const row = new Map((group.clans || []).map((c) => [c.tag, { tag: c.tag, name: c.name, stars: 0, destruction: 0, wins: 0, played: 0 }]));
  for (const { war } of wars) {
    if (war.state !== 'warEnded' && war.state !== 'inWar') continue;
    const sides = [[war.clan, war.opponent], [war.opponent, war.clan]];
    for (const [a, b] of sides) {
      const r = row.get(a?.tag);
      if (!r) continue;
      r.stars += a.stars || 0;
      r.destruction += (a.destructionPercentage || 0);
      if (war.state === 'warEnded') {
        r.played += 1;
        const won = (a.stars || 0) > (b.stars || 0) || ((a.stars || 0) === (b.stars || 0) && (a.destructionPercentage || 0) > (b.destructionPercentage || 0));
        if (won) { r.wins += 1; r.stars += 10; }
      }
    }
  }
  return [...row.values()].sort((x, y) => y.stars - x.stars || y.destruction - x.destruction || x.name.localeCompare(y.name));
}

// The clan's own attackers across the league so far, best first.
function performers(wars, clanTag) {
  const by = new Map();
  for (const { war } of wars) {
    const side = war.clan?.tag === clanTag ? war.clan : war.opponent?.tag === clanTag ? war.opponent : null;
    if (!side) continue;
    for (const m of side.members || []) {
      const p = by.get(m.tag) || { name: m.name, stars: 0, destruction: 0, attacks: 0, missed: 0 };
      const a = m.attacks?.[0];
      if (a) { p.stars += a.stars; p.destruction += a.destructionPercentage; p.attacks += 1; } else if (war.state === 'warEnded') p.missed += 1;
      by.set(m.tag, p);
    }
  }
  return [...by.values()].sort((x, y) => y.stars - x.stars || y.destruction - x.destruction);
}

function leagueEmbed({ group, wars, clanTag }) {
  const table = standings(group, wars);
  const liveRound = Math.max(0, ...wars.filter((w) => w.war.state === 'inWar').map((w) => w.round));
  const today = wars.filter((w) => w.round === liveRound);
  const lines = table.map((r, i) => `${String(i + 1).padStart(2, ' ')}. ${r.tag === clanTag ? '➡️ ' : ''}**${r.name}**: ${r.stars}★ · ${r.wins}W of ${r.played} · ${Math.round(r.destruction)}%`);
  const top = performers(wars, clanTag).slice(0, 8).map((p) => `**${p.name}**: ${p.stars}★ from ${p.attacks}${p.missed ? ` · ${p.missed} missed` : ''}`);
  const e = new EmbedBuilder()
    .setTitle(`Clan War League ${group.season || ''}`.trim())
    .setDescription(lines.join('\n').slice(0, 4000) || 'No league data yet.');
  if (today.length) e.addFields({ name: `Round ${liveRound} today`, value: today.map(({ war }) => `${war.clan?.name} ${war.clan?.stars ?? 0} - ${war.opponent?.stars ?? 0} ${war.opponent?.name} · ends ${relTime(war.endTime)}`).join('\n').slice(0, 1024) });
  if (top.length) e.addFields({ name: 'Our attackers', value: top.join('\n').slice(0, 1024) });
  return brand(e, 'League', { color: COLOR.league, note: 'table counts stars + 10 per win' });
}

module.exports = { leagueWars, standings, performers, leagueEmbed };
