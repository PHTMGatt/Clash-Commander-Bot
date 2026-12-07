// Standing boards: cards the bot posts once (owner only, /panel post) and then keeps current by
// editing the same message. Home clan only (CLAN_TAG). The bot never deletes a board; if someone else
// deletes the message, the bot simply stops updating it.
const { warRoomEmbed } = require('./war');
const { leagueWars, leagueEmbed } = require('./league');
const { raidSummary } = require('./raids');
const { welcomeCard } = require('./onboarding');
const { displayTag } = require('./tags');
const { brand, COLOR } = require('./style');

const KINDS = ['welcome', 'warroom', 'league', 'capital'];
const SLOW_MS = 15 * 60e3; // league and capital change slowly and cost more API calls

const quiet = (title, text, section, color) => ({ embeds: [brand({ title, description: text }, section, { color })], allowedMentions: { parse: [] } });

function createBoards({ coc, config, settings, saveSettings, sendTo, editMessage, log = console, now = () => Date.now() }) {
  const home = () => (config.clanTag ? displayTag(config.clanTag) : '');
  const lastSlow = {};

  async function render(kind) {
    if (kind === 'welcome') {
      let clanName = 'the clan';
      if (home()) { try { clanName = (await coc.clan(home())).name || clanName; } catch { /* the card works without the name */ } }
      return welcomeCard({ clanName });
    }
    if (!home()) throw Object.assign(new Error('This board needs the home clan: set CLAN_TAG.'), { status: 400 });
    if (kind === 'warroom') {
      try {
        const war = await coc.currentWar();
        if (!war.state || war.state === 'notInWar') return quiet('War Room', 'No war right now. This board updates by itself when the next one starts.', 'War Room', COLOR.war);
        return { embeds: [warRoomEmbed(war)], allowedMentions: { parse: [] } };
      } catch (e) {
        if (e.status === 404) return quiet('War Room', 'No war right now.', 'War Room', COLOR.war);
        throw e;
      }
    }
    if (kind === 'league') {
      try {
        const group = await coc.leagueGroup(home());
        return { embeds: [leagueEmbed({ group, wars: await leagueWars({ coc, group }), clanTag: home() })], allowedMentions: { parse: [] } };
      } catch (e) {
        if (e.status === 404) return quiet('Clan War League', 'The clan is not in a league week right now. This board updates by itself when one starts.', 'League', COLOR.league);
        throw e;
      }
    }
    const [seasons, clan] = await Promise.all([coc.capitalRaids(home(), 1), coc.clan(home())]);
    return { embeds: [raidSummary({ season: seasons?.items?.[0], clanName: clan.name, clanMembers: clan.memberList || [], now: now() })], allowedMentions: { parse: [] } };
  }

  // Post a board in a channel and remember it so it can be kept current. One board per kind.
  async function post(kind, channelId) {
    if (!KINDS.includes(kind)) throw Object.assign(new Error('Unknown board.'), { status: 400 });
    const msg = await sendTo(channelId, await render(kind));
    saveSettings({ boards: { ...(settings.boards || {}), [kind]: { channelId, messageId: msg?.id ?? null } } });
    return msg;
  }

  // Called every poll. The welcome card is static; the others are edited in place.
  async function refresh() {
    let n = 0;
    for (const [kind, b] of Object.entries(settings.boards || {})) {
      if (kind === 'welcome' || !b?.messageId || !KINDS.includes(kind)) continue;
      if (kind !== 'warroom' && now() - (lastSlow[kind] || 0) < SLOW_MS) continue;
      try {
        await editMessage(b.channelId, b.messageId, await render(kind));
        lastSlow[kind] = now();
        n += 1;
      } catch (e) {
        if (e.code === 10008 || e.code === 10003) { // message or channel is gone: stop, never repost by itself
          const rest = { ...(settings.boards || {}) };
          delete rest[kind];
          saveSettings({ boards: rest });
          log.warn(`The ${kind} board was removed in Discord; the bot stopped updating it.`);
        } else if (e.status !== 503) log.warn(`Could not update the ${kind} board:`, e.message);
      }
    }
    return n;
  }

  return { render, post, refresh, KINDS };
}

module.exports = { createBoards, KINDS };
