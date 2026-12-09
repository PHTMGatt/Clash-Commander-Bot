// Clan Capital raid weekend: summary for any clan, and who still has attacks.
// Source: GET /clans/{tag}/capitalraidseasons (official API). Pure functions, no Discord calls.
const { EmbedBuilder } = require('discord.js');
const { parseTime } = require('./war');
const { brand, COLOR, when, headline } = require('./style');

const at = (t) => { const d = parseTime(t); return d ? when(d.getTime()) : 'soon'; };

const BASE_ATTACKS = 5; // every member gets 5; a 6th (bonus) is earned by finishing a district

const fmt = (n) => Number(n || 0).toLocaleString('en-US');

// The player's line in a raid season. Members who have not attacked yet are not in the API list.
function raidLine(season, playerTag) {
  const m = (season?.members || []).find((x) => x.tag === playerTag);
  if (!m) return { used: 0, limit: BASE_ATTACKS, left: BASE_ATTACKS, looted: 0, listed: false };
  const limit = (m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0);
  return { used: m.attacks ?? 0, limit, left: Math.max(0, limit - (m.attacks ?? 0)), looted: m.capitalResourcesLooted ?? 0, listed: true };
}

function minutesLeft(season, now = Date.now()) {
  const end = parseTime(season?.endTime);
  return end ? Math.round((end.getTime() - now) / 60000) : null;
}

// clanMembers (optional): the clan's memberList, to name who has not raided at all yet.
function raidSummary({ season, clanName, playerTag, clanMembers = [], now = Date.now() }) {
  const e = new EmbedBuilder().setTitle(`🏰 Raid weekend${season && season.state !== 'ongoing' ? ' results' : ''}: ${clanName || 'Clan'}`);
  if (!season) return brand(e.setDescription('No raid weekend found for this clan yet.'), 'Clan Capital', { color: COLOR.capital });
  const live = season.state === 'ongoing';
  const raiders = [...(season.members || [])].sort((a, b) => (b.capitalResourcesLooted || 0) - (a.capitalResourcesLooted || 0));
  const top = raiders.slice(0, 5).map((m, i) => `${i + 1}. **${m.name}**: ${fmt(m.capitalResourcesLooted)} (${m.attacks}/${(m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0)})`);
  const withLeft = raiders.filter((m) => (m.attacks ?? 0) < (m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0));
  const raidedTags = new Set(raiders.map((m) => m.tag));
  const notYet = clanMembers.filter((m) => !raidedTags.has(m.tag));

  e.setDescription(live ? `**Live.** Ends ${at(season.endTime)}.${withLeft.length || notYet.length ? '\n**Do now:** use your raid attacks.' : ''}` : `**Over.** Ended ${at(season.endTime)}.`)
    .addFields(
      { name: 'Capital gold looted', value: fmt(season.capitalTotalLoot), inline: true },
      { name: 'Raids completed', value: fmt(season.raidsCompleted), inline: true },
      { name: 'Attacks used', value: fmt(season.totalAttacks), inline: true },
      { name: 'Districts destroyed', value: fmt(season.enemyDistrictsDestroyed), inline: true },
    );
  if (!live && (season.offensiveReward || season.defensiveReward)) {
    e.addFields({ name: 'Raid medals (each)', value: fmt((season.offensiveReward || 0) + (season.defensiveReward || 0)), inline: true });
  }
  if (playerTag) {
    const me = raidLine(season, playerTag);
    e.addFields({ name: 'You', value: `${me.used}/${me.limit} attacks · ${fmt(me.looted)} looted${live && me.left ? ` · **${me.left} left**` : ''}`, inline: false });
  }
  e.addFields({ name: 'Top raiders', value: top.join('\n') || 'Nobody has raided yet.' });
  if (live) {
    const lines = [
      ...withLeft.map((m) => `• ${m.name}: ${(m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0) - (m.attacks ?? 0)} left`),
      ...notYet.map((m) => `• ${m.name}: not started (5)`),
    ];
    if (lines.length) e.addFields({ name: `Still have attacks (${lines.length})`, value: (lines.slice(0, 20).join('\n') + (lines.length > 20 ? `\n…and ${lines.length - 20} more` : '')).slice(0, 1024) });
    else e.addFields({ name: 'Still have attacks', value: '✅ Everyone listed has used all attacks.' });
  }
  // Weekend over: who left attacks on the table, and who in the clan never raided.
  if (!live) {
    const unused = withLeft.map((m) => `• ${m.name}: ${(m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0) - (m.attacks ?? 0)} unused`);
    if (unused.length) e.addFields({ name: `Attacks left unused (${unused.length})`, value: (unused.slice(0, 20).join('\n') + (unused.length > 20 ? `\n…and ${unused.length - 20} more` : '')).slice(0, 1024) });
    if (clanMembers.length) {
      const names = notYet.map((m) => m.name);
      e.addFields({ name: `Did not raid (${names.length})`, value: names.length ? (names.slice(0, 30).join(', ') + (names.length > 30 ? ` …and ${names.length - 30} more` : '')).slice(0, 1024) : '✅ Every current member raided.' });
    }
  }
  // Participation: who took part out of the clan, when the member list is known.
  if (clanMembers.length) e.addFields({ name: 'Participation', value: `${raiders.filter((m) => clanMembers.some((c) => c.tag === m.tag)).length} of ${clanMembers.length} members have raided`, inline: true });
  return brand(e, 'Clan Capital', { color: COLOR.capital, note: !live && clanMembers.length ? 'member list as of today' : '' });
}

// The headline of the weekend summary post (what a phone notification shows).
function raidHeadline({ season, clanMembers = [] }) {
  const raiders = season?.members || [];
  const unused = raiders.reduce((s, m) => s + Math.max(0, (m.attackLimit ?? BASE_ATTACKS) + (m.bonusAttackLimit ?? 0) - (m.attacks ?? 0)), 0);
  const who = clanMembers.length ? `${raiders.filter((m) => clanMembers.some((c) => c.tag === m.tag)).length} of ${clanMembers.length} members raided` : `${raiders.length} raider${raiders.length === 1 ? '' : 's'}`;
  return headline(`🏰 Raid weekend over: ${fmt(season?.capitalTotalLoot)} capital gold looted, ${who}. ${unused ? `${unused} attack${unused === 1 ? '' : 's'} left unused.` : 'No attacks left unused.'}`);
}

module.exports = { raidLine, raidSummary, raidHeadline, minutesLeft, BASE_ATTACKS };
