// Season donation leaderboard for any clan, from GET /clans/{tag} memberList (official API).
// The game resets these counters at each season end, so this is "this season so far".
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR } = require('./style');

const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const ratio = (given, got) => (got ? (given / got).toFixed(2) : given ? '∞' : '-');

function donationBoard({ clan, playerTag, top = 15 }) {
  const members = [...(clan?.memberList || [])].sort((a, b) => (b.donations || 0) - (a.donations || 0) || (a.donationsReceived || 0) - (b.donationsReceived || 0));
  const given = members.reduce((s, m) => s + (m.donations || 0), 0);
  const received = members.reduce((s, m) => s + (m.donationsReceived || 0), 0);
  const lines = members.slice(0, top).map((m, i) => `${i + 1}. ${m.tag === playerTag ? '➡️ ' : ''}**${m.name}**: ${fmt(m.donations)} given · ${fmt(m.donationsReceived)} recv (${ratio(m.donations, m.donationsReceived)})`);
  const e = new EmbedBuilder()
    .setTitle(`🎁 Donations this season: ${clan?.name || 'Clan'}`)
    .setDescription(lines.join('\n').slice(0, 4000) || 'No members found.')
    .addFields(
      { name: 'Clan total', value: `${fmt(given)} given · ${fmt(received)} received`, inline: true },
      { name: 'Members', value: String(members.length), inline: true },
    );
  const rank = members.findIndex((m) => m.tag === playerTag);
  if (rank >= top) {
    const m = members[rank];
    e.addFields({ name: 'You', value: `#${rank + 1} **${m.name}**: ${fmt(m.donations)} given · ${fmt(m.donationsReceived)} recv (${ratio(m.donations, m.donationsReceived)})` });
  }
  const zero = members.filter((m) => !m.donations).length;
  if (zero) e.addFields({ name: 'Not donated yet', value: `${zero} member${zero === 1 ? ' has' : 's have'} not donated yet this season.` });
  return brand(e, 'Donations', { color: COLOR.ok });
}

module.exports = { donationBoard, ratio };
