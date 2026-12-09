// Player companion commands: useful in any clan, for any linked account. Official CoC API only.
const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { displayTag, normalizeTag } = require('./tags');
const { playerEmbed, snapshotOf, progressSince, myWarLine } = require('./player');
const { clanCwlWars, cwlSummary } = require('./cwl');
const { liveWar, whenText } = require('./reminders');
const { raidSummary } = require('./raids');
const { donationBoard } = require('./donations');
const { gamesEmbed } = require('./games');
const { callsEmbed } = require('./calls');
const { friendlyError } = require('./errors');
const { isOwner } = require('./owner');
const { warRoomEmbed } = require('./war');
const { leagueWars, leagueEmbed } = require('./league');

// The tag option. `mine`: autocomplete offers the member's own linked accounts (any tag can still be typed).
const tagOpt = (required, { mine = true, about = 'Player tag, e.g. #2PP0JC8' } = {}) => (o) => o.setName('tag').setDescription(about).setRequired(required).setMaxLength(16).setAutocomplete(mine);
const yourTag = (o) => tagOpt(false, { about: 'Which of your linked accounts (default: your first one)' })(o);

const definitions = [
  new SlashCommandBuilder().setName('link').setDescription('Link your Clash account (works in any clan, up to 5 accounts)')
    .addStringOption(tagOpt(true, { mine: false }))
    .addStringOption((o) => o.setName('api_token').setDescription('Optional proof it is yours: in game Settings > More Settings > API token').setMaxLength(32)),
  new SlashCommandBuilder().setName('unlink').setDescription('Unlink one of your accounts').addStringOption(tagOpt(true, { about: 'The linked account to remove' })),
  new SlashCommandBuilder().setName('me').setDescription('Your linked accounts: Town Hall, trophies and clan'),
  new SlashCommandBuilder().setName('player').setDescription('Profile of any player: Town Hall, heroes, war stars, donations').addStringOption(tagOpt(true)),
  new SlashCommandBuilder().setName('mywar').setDescription('Your current war or CWL round: attacks left, stars, time left').addStringOption(yourTag),
  new SlashCommandBuilder().setName('cwl').setDescription('Your Clan War League week: stars each round, missed attacks').addStringOption(yourTag),
  new SlashCommandBuilder().setName('progress').setDescription('Upgrades you finished since your last /progress').addStringOption(yourTag),
  new SlashCommandBuilder().setName('warroom').setDescription("Your clan's war: score, attacks used, who is left, who missed").addStringOption(yourTag),
  new SlashCommandBuilder().setName('league').setDescription("Clan War League table, today's matchups and your clan's attackers").addStringOption(yourTag),
  new SlashCommandBuilder().setName('raids').setDescription('Clan Capital raid weekend: loot, top raiders, who still has attacks').addStringOption(yourTag),
  new SlashCommandBuilder().setName('games').setDescription('Clan Games points this event, for you and linked clanmates').addStringOption(yourTag),
  new SlashCommandBuilder().setName('donations').setDescription('Season donations for your clan: given, received, ratio, your rank').addStringOption(yourTag),
  new SlashCommandBuilder().setName('call').setDescription('Claim an enemy base in your current war or CWL round')
    .addIntegerOption((o) => o.setName('base').setDescription('Enemy map position, e.g. 7').setRequired(true).setMinValue(1).setMaxValue(50))
    .addStringOption(yourTag),
  new SlashCommandBuilder().setName('uncall').setDescription('Free a base you called')
    .addIntegerOption((o) => o.setName('base').setDescription('Enemy map position').setRequired(true).setMinValue(1).setMaxValue(50))
    .addStringOption(yourTag),
  new SlashCommandBuilder().setName('calls').setDescription('The base-call board for your current war (posted for the clan)').addStringOption(yourTag),
  new SlashCommandBuilder().setName('remind').setDescription('DM me before war, CWL or raid weekend ends if I still have attacks')
    .addStringOption((o) => o.setName('mode').setDescription('on or off').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })),
].map((c) => c.toJSON());

const NAMES = new Set(definitions.map((d) => d.name));

const apiError = (e) => friendlyError(e);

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

// The clan an account is in today, or a user-facing error.
async function clanOf(coc, tag) {
  const p = await coc.player(tag);
  if (!p.clan) throw Object.assign(new Error(`**${p.name}** is not in a clan.`), { status: 400 });
  return p;
}

async function handleCompanion(interaction, { coc, links, games, calls, config = {}, now = () => Date.now() }) {
  if (!NAMES.has(interaction.commandName)) return false;
  // Boards meant for the whole clan are posted publicly; personal views stay ephemeral.
  const isPublic = interaction.commandName === 'calls';
  await interaction.deferReply(isPublic ? {} : { flags: MessageFlags.Ephemeral });
  const done = (x) => interaction.editReply(x);
  const SRC = '\n-# Data: auto (Clash API)'; // plain-text answers carry the same source mark as the cards
  try {
    await run();
  } catch (e) {
    if (e.status === undefined) console.error(`/${interaction.commandName} failed:`, e.message);
    await done(`⚠️ ${apiError(e)}`).catch(() => {});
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
        const { movedFrom } = links.link(uid, tag, { verified, name: p.name });
        links.swapSnapshot(uid, tag, snapshotOf(p, now()));
        try { games?.observe(p, now()); } catch { /* tracking is best effort */ }
        const moved = movedFrom.length ? ' It was linked to another member before; the token proved it is yours, so it moved to you.' : '';
        const count = links.tags(uid).length;
        return await done(`✅ Linked **${p.name}** (${tag})${verified ? ' ✔️ verified' : ''}.${moved}${count > 1 ? ` You have ${count} accounts linked; commands use your first one unless you pick one in the tag option.` : ''} Try /mywar, /warroom, /raids, /calls or /remind mode:on. All commands: /help.`);
      }
      case 'unlink': {
        const tag = displayTag(interaction.options.getString('tag', true));
        return await done(links.unlink(uid, tag) ? `Unlinked ${tag}.` : `${tag} was not linked to you.`);
      }
      case 'me': {
        const tags = links.tags(uid);
        if (!tags.length) return await done('Nothing linked yet: /link tag:#YOURTAG');
        const players = await Promise.all(tags.map((t) => coc.player(t).catch(() => null)));
        players.forEach((p, i) => { if (p) links.setName?.(uid, tags[i], p.name); });
        const lines = players.map((p, i) => (p ? `**${p.name}** ${tags[i]}${links.account(uid, tags[i])?.verified ? ' ✔️' : ''}: TH${p.townHallLevel}, ${p.trophies} 🏆, ${p.clan ? p.clan.name : 'no clan'}` : `${tags[i]}: could not load`));
        return await done(lines.join('\n') + SRC);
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
        const me = myWarLine(war, p.tag, now());
        if (!me?.inWar) return await done(`**${p.clan.name}** is in ${war.isCwl ? 'CWL' : 'a war'} vs **${war.opponent?.name}**, but **${p.name}** is not in the lineup.`);
        // Over (by state or by the clock) says so; never "ends in -1h -5m".
        const time = war.state === 'preparation' ? ' (preparation day)'
          : war.state === 'warEnded' || (me.minutesLeft != null && me.minutesLeft <= 0) ? ' (war over)'
            : me.minutesLeft == null ? '' : `, ends in ${Math.floor(me.minutesLeft / 60)}h ${me.minutesLeft % 60}m${whenText(now() + me.minutesLeft * 60e3)}`;
        return await done(`⚔️ **${p.name}** (#${me.mapPosition}) in ${war.isCwl ? 'CWL' : 'war'} vs **${war.opponent?.name}**${time}\nAttacks left: **${me.left}/${me.apm}** · Stars: **${me.stars}** · Avg destruction: **${me.destruction}%**\nScore: ${war.clan?.stars ?? 0} - ${war.opponent?.stars ?? 0}${SRC}`);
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
        const snap = snapshotOf(p, now());
        const prev = links.swapSnapshot(uid, tag, snap);
        const ups = progressSince(prev, snap);
        if (!ups) return await done(`Baseline saved for **${p.name}**. Run /progress again after your next upgrades.`);
        const since = prev.at.slice(0, 10);
        return await done((ups.length ? `📈 **${p.name}** since ${since}:\n${ups.slice(0, 40).map((u) => `• ${u}`).join('\n')}` : `No finished upgrades since ${since}.`) + SRC);
      }
      case 'remind': {
        const on = interaction.options.getString('mode', true) === 'on';
        links.setRemind(uid, on);
        return await done(on ? '🔔 I will DM you 2h and 30m before a war or CWL round ends, and 8h and 90m before raid weekend ends, if you still have attacks. (Your DMs must be open to this server.)' : '🔕 Reminders off.');
      }
      case 'warroom': {
        const p = await clanOf(coc, pickAccount(interaction, links));
        const war = await liveWar(coc, p.clan.tag, { includePrep: true });
        if (!war) return await done(`**${p.clan.name}** is not in a war or CWL round right now (or its war log is private).`);
        return await done({ embeds: [warRoomEmbed(war)] });
      }
      case 'league': {
        const p = await clanOf(coc, pickAccount(interaction, links));
        let group;
        try { group = await coc.leagueGroup(p.clan.tag); } catch (e) {
          if (e.status === 404) return await done(`**${p.clan.name}** is not in Clan War League right now.`);
          throw e;
        }
        return await done({ embeds: [leagueEmbed({ group, wars: await leagueWars({ coc, group }), clanTag: p.clan.tag })] });
      }
      case 'raids': {
        const p = await clanOf(coc, pickAccount(interaction, links));
        const [seasons, clan] = await Promise.all([coc.capitalRaids(p.clan.tag, 1), coc.clan(p.clan.tag).catch(() => null)]);
        return await done({ embeds: [raidSummary({ season: seasons?.items?.[0], clanName: p.clan.name, playerTag: p.tag, clanMembers: clan?.memberList || [], now: now() })] });
      }
      case 'donations': {
        const p = await clanOf(coc, pickAccount(interaction, links));
        return await done({ embeds: [donationBoard({ clan: await coc.clan(p.clan.tag), playerTag: p.tag })] });
      }
      case 'games': {
        if (!games) return await done('Clan Games tracking is not running on this bot.');
        const p = await coc.player(pickAccount(interaction, links));
        const t = now();
        games.observe(p, t);
        return await done({ embeds: [gamesEmbed({ player: p, mine: games.pointsFor(p.tag, t), board: p.clan ? games.board(p.clan.tag, t) : [], window: games.window(t) })] });
      }
      case 'call':
      case 'uncall':
      case 'calls': {
        if (!calls) return await done('The base-call board is not running on this bot.');
        const p = await clanOf(coc, pickAccount(interaction, links));
        const war = await liveWar(coc, p.clan.tag, { includePrep: true });
        if (!war) return await done(`**${p.clan.name}** is not in a war or CWL round right now (or its war log is private).`);
        if (interaction.commandName === 'calls') {
          return await done({ embeds: [callsEmbed({ war, board: calls.board(p.clan.tag, war), isCwl: war.isCwl })] });
        }
        const base = interaction.options.getInteger('base', true);
        if (interaction.commandName === 'call') {
          const { enemy } = calls.claim(p.clan.tag, war, base, { tag: p.tag, name: p.name, discordId: uid });
          return await done(`📌 **${p.name}** called base **#${base}** (TH${enemy.townhallLevel ?? '?'} ${enemy.name}). See /calls.`);
        }
        const force = isOwner(config, uid) || Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages));
        const r = calls.release(p.clan.tag, war, base, { discordId: uid, force });
        return await done(r.removed ? `Freed base **#${base}** (was ${r.call.name}).` : r.reason);
      }
    }
  }
}

// Autocomplete for the tag option: the member's own linked accounts, by name and tag. No API calls,
// never throws (Discord gives an autocomplete 3 seconds; an error just shows no suggestions).
async function autocomplete(interaction, { links }) {
  if (!NAMES.has(interaction.commandName)) return false;
  try {
    const typed = String(interaction.options.getFocused?.() ?? '').trim().toUpperCase().replace(/^#/, '');
    const uid = interaction.user.id;
    const choices = links.tags(uid)
      .map((t) => { const name = links.account(uid, t)?.name; return { name: `${name ? `${name} ` : ''}${t}`.slice(0, 100), value: t }; })
      .filter((c) => !typed || c.name.toUpperCase().includes(typed))
      .slice(0, 25);
    await interaction.respond(choices);
  } catch {
    await interaction.respond?.([]).catch?.(() => {});
  }
  return true;
}

module.exports = { definitions, handleCompanion, autocomplete, pickAccount, apiError, normalizeTag };
