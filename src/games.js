// Clan Games points, measured from the official API. The API has no Clan Games endpoint, but every
// player's "Games Champion" achievement counts lifetime Clan Games points. Points this event =
// value now - value just before the event started. We sample linked accounts in the days before and
// during the event; a baseline taken after the start is marked "partial" (points earned before the
// bot first saw the account are missing).
//
// Usual schedule: the 22nd 08:00 UTC to the 28th 08:00 UTC. Supercell occasionally shifts it;
// GAMES_START_DAY / GAMES_END_DAY (env) override the days.
const { EmbedBuilder } = require('discord.js');
const { createJsonStore } = require('./store');
const { displayTag } = require('./tags');
const { brand, COLOR } = require('./style');

const ACHIEVEMENT = 'Games Champion';
const HOUR = 3600e3;

function gamesWindow(now = Date.now(), { startDay = 22, endDay = 28, hourUtc = 8 } = {}) {
  const d = new Date(now);
  const y = d.getUTCFullYear(), m = d.getUTCMonth();
  const start = Date.UTC(y, m, startDay, hourUtc), end = Date.UTC(y, m, endDay, hourUtc);
  const key = `${y}-${String(m + 1).padStart(2, '0')}`;
  const nextStart = now < start ? start : Date.UTC(y, m + 1, startDay, hourUtc);
  return { key, start, end, active: now >= start && now < end, ended: now >= end, nextStart };
}

const gamesValue = (p) => (p.achievements || []).find((a) => a.name === ACHIEVEMENT)?.value;

function createGamesTracker(file, { schedule = {}, log = console } = {}) {
  const store = createJsonStore(file, () => ({ accounts: {}, events: {} }), { log });
  const d = store.data;
  d.accounts ||= {};
  d.events ||= {};

  // Record one player sample. Returns true if anything was stored.
  function observe(p, now = Date.now()) {
    const value = gamesValue(p);
    if (typeof value !== 'number') return false;
    const tag = displayTag(p.tag);
    const w = gamesWindow(now, schedule);
    const a = (d.accounts[tag] ||= {});
    a.name = p.name;
    a.clan = p.clan?.tag || null;
    if (w.active) {
      const ev = (d.events[w.key] ||= {});
      if (!ev[tag]) {
        const preOk = a.pre && a.pre.at >= w.start - 48 * HOUR && a.pre.at < w.start;
        ev[tag] = { base: preOk ? a.pre.value : value, partial: !preOk && now - w.start > HOUR / 2, since: now };
      }
      ev[tag].latest = value;
    } else if (!w.ended) {
      a.pre = { at: now, value };
    } else if (d.events[w.key]?.[tag] && d.events[w.key][tag].latest !== value && now - w.end < 2 * HOUR) {
      d.events[w.key][tag].latest = value; // points scored in the last minutes still count
    }
    // Keep three months of history.
    for (const k of Object.keys(d.events).sort().slice(0, -3)) delete d.events[k];
    store.save();
    return true;
  }

  // This month's event for one account: { points, partial, window } or null if not tracked.
  function pointsFor(tag, now = Date.now()) {
    const w = gamesWindow(now, schedule);
    const e = d.events[w.key]?.[displayTag(tag)];
    if (!e) return null;
    return { points: Math.max(0, (e.latest ?? e.base) - e.base), partial: Boolean(e.partial), window: w };
  }

  // Tracked accounts currently in this clan, best first.
  function board(clanTag, now = Date.now()) {
    return Object.entries(d.accounts)
      .filter(([, a]) => a.clan === clanTag)
      .map(([tag, a]) => ({ tag, name: a.name, ...(pointsFor(tag, now) || { points: null }) }))
      .filter((x) => x.points !== null)
      .sort((x, y) => y.points - x.points);
  }

  return { observe, pointsFor, board, window: (now) => gamesWindow(now, schedule) };
}

function gamesEmbed({ player, mine, board, window: w }) {
  const ts = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
  const e = new EmbedBuilder().setTitle(`🎯 Clan Games: ${player.clan?.name || player.name}`);
  if (!w.active && !w.ended) e.setDescription(`Next Clan Games (usual schedule) start ${ts(w.nextStart)}. I'll start counting your points then.`);
  else if (w.active) e.setDescription(`**Live.** Ends ${ts(w.end)} (usual schedule).`);
  else e.setDescription(`This month's Clan Games ended. Next ones ${ts(w.nextStart)}.`);
  if (mine) e.addFields({ name: `${player.name}`, value: `**${mine.points.toLocaleString('en-US')}** points${mine.partial ? ' (counting started mid-event, so this is a minimum)' : ''}` });
  else if (w.active || w.ended) e.addFields({ name: player.name, value: 'Not tracked this event yet. It is now; check again later.' });
  if (board.length > 1) e.addFields({ name: 'Linked members in this clan', value: board.slice(0, 20).map((b, i) => `${i + 1}. **${b.name}**: ${b.points.toLocaleString('en-US')}${b.partial ? '+' : ''}`).join('\n').slice(0, 1024) });
  e.addFields({ name: 'How this is counted', value: 'From the Games Champion achievement. Only members who link are tracked. Event dates follow the usual schedule.' });
  return brand(e, 'Clan Games', { color: COLOR.league, note: 'event dates: usual schedule, not from the API' });
}

module.exports = { createGamesTracker, gamesWindow, gamesValue, gamesEmbed, ACHIEVEMENT };
