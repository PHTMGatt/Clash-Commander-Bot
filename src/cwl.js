// Clan War League: find the clan's war in each round and summarize the player's league so far.
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR } = require('./style');

const realTags = (round) => (round.warTags || []).filter((t) => t && t !== '#0');

// Walk rounds (newest first when `latestFirst`), fetching wars until the clan's war of each round is found.
async function clanCwlWars({ coc, group, clanTag, maxRounds = 7, latestFirst = false }) {
  const rounds = (group.rounds || []).filter((r) => realTags(r).length).slice(0, maxRounds);
  if (latestFirst) rounds.reverse();
  const out = [];
  for (const round of rounds) {
    for (const warTag of realTags(round)) {
      const war = await coc.cwlWar(warTag);
      // warTag is kept so a round can be fetched again after it leaves the "current" view.
      if (war.clan?.tag === clanTag) { out.push({ ...war, warTag }); break; }
      if (war.opponent?.tag === clanTag) { out.push({ ...war, warTag, clan: war.opponent, opponent: war.clan }); break; }
    }
    if (latestFirst && out.length && out[out.length - 1].state === 'inWar') break; // the live round is enough
  }
  return out;
}

function cwlSummary({ group, wars, clanTag, playerTag }) {
  let stars = 0, attacks = 0, missed = 0, dest = 0, rounds = 0;
  const lines = [];
  wars.forEach((w, i) => {
    const me = (w.clan?.members || []).find((m) => m.tag === playerTag);
    const result = w.state === 'warEnded' ? (w.clan.stars > w.opponent.stars || (w.clan.stars === w.opponent.stars && w.clan.destructionPercentage > w.opponent.destructionPercentage) ? 'W' : 'L') : w.state === 'inWar' ? 'live' : 'prep';
    let mine = 'not in lineup';
    if (me) {
      rounds += 1;
      const a = me.attacks?.[0];
      if (a) { attacks += 1; stars += a.stars; dest += a.destructionPercentage; mine = `${'★'.repeat(a.stars)}${'☆'.repeat(3 - a.stars)} ${a.destructionPercentage}%`; }
      else if (w.state === 'warEnded') { missed += 1; mine = 'missed'; }
      else mine = 'attack left';
    }
    lines.push(`R${i + 1} vs ${w.opponent?.name ?? '?'} (${result}): ${mine}`);
  });
  const clan = (group.clans || []).find((c) => c.tag === clanTag);
  return brand(new EmbedBuilder()
    .setTitle(`CWL ${group.season || ''}: ${clan?.name || clanTag}`.trim())
    .setDescription(lines.join('\n').slice(0, 4000) || 'No rounds started yet.')
    .addFields(
      { name: 'Your stars', value: `${stars} from ${attacks} attack${attacks === 1 ? '' : 's'}`, inline: true },
      { name: 'Avg destruction', value: attacks ? `${Math.round(dest / attacks)}%` : '-', inline: true },
      { name: 'Missed', value: String(missed), inline: true },
      { name: 'In lineup', value: `${rounds} of ${wars.length} round${wars.length === 1 ? '' : 's'}`, inline: true },
    ), 'League', { color: COLOR.league });
}

module.exports = { clanCwlWars, cwlSummary };
