// Player companion commands: useful in any clan, for any linked account. Official CoC API only.
const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { displayTag, normalizeTag } = require('./tags');
const { playerEmbed, snapshotOf, progressSince, myWarLine } = require('./player');
const { clanCwlWars, cwlSummary } = require('./cwl');
const { liveWar } = require('./reminders');

const tagOpt = (required) => (o) => o.setName('tag').setDescription('Player tag, e.g. #2PP0JC8').setRequired(required).setMaxLength(16);

const definitions = [
  new SlashCommandBuilder().setName('link').setDescription('Link your Clash account (works in any clan)')
    .addStringOption(tagOpt(true))
    .addStringOption((o) => o.setName('api_token').setDescription('Optional: in-game Settings > More Settings > API token, proves it is yours').setMaxLength(32)),
  new SlashCommandBuilder().setName('unlink').setDescription('Unlink one of your accounts').addStringOption(tagOpt(true)),
  new SlashCommandBuilder().setName('me').setDescription('Your linked accounts at a glance'),
  new SlashCommandBuilder().setName('player').setDescription('Profile of any player').addStringOption(tagOpt(true)),
  new SlashCommandBuilder().setName('mywar').setDescription('Your current war or CWL round: attacks left, stars, time').addStringOption(tagOpt(false)),
  new SlashCommandBuilder().setName('cwl').setDescription('Your Clan War League so far: stars per round, missed attacks').addStringOption(tagOpt(false)),
  new SlashCommandBuilder().setName('progress').setDescription('Upgrades finished since your last /progress').addStringOption(tagOpt(false)),
  new SlashCommandBuilder().setName('remind').setDescription('DM me before war ends if I still have attacks')
    .addStringOption((o) => o.setName('mode').setDescription('on or off').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })),
].map((c) => c.toJSON());

const NAMES = new Set(definitions.map((d) => d.name));

const apiError = (e) =>
  e.status === 404 ? 'Not found (check the tag).' :
  e.status === 403 ? 'The Clash API refused this (private war log, or the API key/IP is wrong).' :
  e.status === 400 ? e.message :
  e.status === 0 ? 'Clash features are off (COC_TOKEN missing).' : 'The Clash API did not answer. Try again shortly.';

// Which account: the given tag (must be yours for personal commands), else your first linked one.
function pickAccount(interaction, links, { mustOwn = true } = {}) {
  const given = interaction.options.getString('tag');
  const mine = links.tags(interaction.user.id);
  if (given) {
    const t = displayTag(given);
    if (mustOwn && !mine.includes(t)) throw Object.assign(new Error(`${t} is not linked to you. Use /link first.`), { status: 400 });
    return t;
  }
  if (!mine.length) throw Object.assign(new Error('Link an account first: /link tag:#YOURTAG'), { status: 400 });
  return mine[0];
}

async function handleCompanion(interaction, { coc, links }) {
  if (!NAMES.has(interaction.commandName)) return false;
  const eph = { flags: MessageFlags.Ephemeral };
  await interaction.deferReply(eph);
  const done = (x) => interaction.editReply(x);
  try {
    await run();
  } catch (e) {
    if (e.status === undefined) console.error(`/${interaction.commandName} failed:`, e.message);
    await done(`⚠️ ${e.status === undefined ? e.message : apiError(e)}`).catch(() => {});
  }
  return true;

  async function run() {
    const uid = interaction.user.id;
    switch (interaction.commandName) {
      case 'link': {
        const tag = displayTag(interaction.options.getString('tag', true));
        const apiToken = interaction.options.getString('api_token');
        const p = await coc.player(tag);
        let verified = false;
        if (apiToken) {
          const r = await coc.verifyToken(tag, apiToken);
          if (r.status !== 'ok') return await done('❌ That API token is not valid for this account (tokens are single-use; get a fresh one in game).');
          verified = true;
        }
        links.link(uid, tag, { verified });
        links.swapSnapshot(uid, tag, snapshotOf(p));
        return await done(`✅ Linked **${p.name}** (${tag})${verified ? ' ✔️ verified' : ''}. Try /mywar, /cwl, /progress or /remind mode:on.`);
      }
      case 'unlink': {
        const tag = displayTag(interaction.options.getString('tag', true));
        return await done(links.unlink(uid, tag) ? `Unlinked ${tag}.` : `${tag} was not linked to you.`);
      }
      case 'me': {
        const tags = links.tags(uid);
        if (!tags.length) return await done('Nothing linked yet: /link tag:#YOURTAG');
        const players = await Promise.all(tags.map((t) => coc.player(t).catch(() => null)));
        const lines = players.map((p, i) => (p ? `**${p.name}** ${tags[i]}${links.account(uid, tags[i])?.verified ? ' ✔️' : ''}: TH${p.townHallLevel}, ${p.trophies} 🏆, ${p.clan ? p.clan.name : 'no clan'}` : `${tags[i]}: could not load`));
        return await done(lines.join('\n'));
      }
      case 'player': {
        const p = await coc.player(interaction.options.getString('tag', true));
        return await done({ embeds: [playerEmbed(p)] });
      }
      case 'mywar': {
        const tag = pickAccount(interaction, links);
        const p = await coc.player(tag);
        if (!p.clan) return await done(`**${p.name}** is not in a clan.`);
        const war = await liveWar(coc, p.clan.tag);
        if (!war) return await done(`**${p.clan.name}** is not in a war right now (or its war log is private).`);
        const me = myWarLine(war, p.tag);
        if (!me?.inWar) return await done(`**${p.clan.name}** is in ${war.isCwl ? 'CWL' : 'a war'} vs **${war.opponent?.name}**, but **${p.name}** is not in the lineup.`);
        const time = me.minutesLeft == null ? '' : war.state === 'preparation' ? ' (preparation day)' : `, ends in ${Math.floor(me.minutesLeft / 60)}h ${me.minutesLeft % 60}m`;
        return await done(`⚔️ **${p.name}** (#${me.mapPosition}) in ${war.isCwl ? 'CWL' : 'war'} vs **${war.opponent?.name}**${time}\nAttacks left: **${me.left}/${me.apm}** · Stars: **${me.stars}** · Avg destruction: **${me.destruction}%**\nScore: ${war.clan?.stars ?? 0} - ${war.opponent?.stars ?? 0}`);
      }
      case 'cwl': {
        const tag = pickAccount(interaction, links);
        const p = await coc.player(tag);
        if (!p.clan) return await done(`**${p.name}** is not in a clan.`);
        let group;
        try { group = await coc.leagueGroup(p.clan.tag); } catch (e) {
          if (e.status === 404) return await done(`**${p.clan.name}** is not in Clan War League right now.`);
          throw e;
        }
        const wars = await clanCwlWars({ coc, group, clanTag: p.clan.tag });
        return await done({ embeds: [cwlSummary({ group, wars, clanTag: p.clan.tag, playerTag: p.tag })] });
      }
      case 'progress': {
        const tag = pickAccount(interaction, links);
        const p = await coc.player(tag);
        const prev = links.swapSnapshot(uid, tag, snapshotOf(p));
        const ups = progressSince(prev, snapshotOf(p));
        if (!ups) return await done(`Baseline saved for **${p.name}**. Run /progress again after your next upgrades.`);
        const since = prev.at.slice(0, 10);
        return await done(ups.length ? `📈 **${p.name}** since ${since}:\n${ups.slice(0, 40).map((u) => `• ${u}`).join('\n')}` : `No finished upgrades since ${since}.`);
      }
      case 'remind': {
        const on = interaction.options.getString('mode', true) === 'on';
        links.setRemind(uid, on);
        return await done(on ? '🔔 I will DM you 2h and 30m before a war or CWL round ends if you still have attacks. (Your DMs must be open to this server.)' : '🔕 Reminders off.');
      }
    }
  }
}

module.exports = { definitions, handleCompanion, pickAccount, apiError, normalizeTag };
