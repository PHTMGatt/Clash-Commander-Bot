// Personal attack reminders by DM, in whatever clan each linked account is in today.
// Regular wars and CWL. One DM per account per war per threshold (deduped across restarts by `fired`).
const { myWarLine } = require('./player');
const { clanCwlWars } = require('./cwl');
const { raidLine, minutesLeft: raidMinutesLeft } = require('./raids');
const { span } = require('./style');

const keyOf = (tag, war, t) => `me:${tag}:${war.startTime || war.preparationStartTime || 'x'}:${t}`;

const raidKey = (tag, season, t) => `raid:${tag}:${season.startTime || 'x'}:${t}`;

// Discord errors that retrying cannot fix: DMs closed to the bot (50007), unknown user (10013).
// The reminder stays marked as sent, so a member with closed DMs is tried once per threshold, not
// on every poll for hours. Anything else (Discord down, network) is retried next pass.
const PERMANENT_DM = new Set([50007, 10013]);
const permanentDm = (e) => PERMANENT_DM.has(e?.code) || PERMANENT_DM.has(e?.rawError?.code);

// The end time as Discord timestamps: each member sees it in their own time zone (e.g. "at 9:30 PM,
// in 2 hours"); the "ends in Xh Ym" before it stays right even in a client that shows raw text.
const whenText = (ms) => { const s = Math.floor(ms / 1000); return ` (<t:${s}:t>, <t:${s}:R>)`; };

// Raid weekends run Friday 07:00 UTC to Monday 07:00 UTC; skip the API calls on the other days.
function raidWeekendPossible(now = Date.now()) {
  const d = new Date(now);
  const day = d.getUTCDay(), h = d.getUTCHours();
  return (day === 5 && h >= 7) || day === 6 || day === 0 || (day === 1 && h < 8);
}

function createReminders({ coc, links, sendDM, fired, saveFired = () => {}, thresholds = [120, 30], raidThresholds = [480, 90], log = console, now = () => Date.now() }) {
  let running = false;
  return async function remindOnce() {
    if (running) return 0;
    running = true;
    let sent = 0;
    const warByClan = new Map(); // one fetch per clan per pass
    const raidByClan = new Map();
    const raidsOn = raidThresholds.length > 0 && typeof coc.capitalRaids === 'function' && raidWeekendPossible(now());
    let maintenance = false;
    let dirty = false; // fired keys kept for undeliverable DMs must be saved too
    try {
      for (const user of links.reminderUsers()) {
        for (const tag of user.tags) {
          if (maintenance) break; // game is down: nothing more to learn this pass
          try {
            const p = await coc.player(tag);
            if (!p.clan?.tag) continue;
            if (raidsOn) sent += await raidReminder(user, p);
            if (!warByClan.has(p.clan.tag)) warByClan.set(p.clan.tag, await liveWar(coc, p.clan.tag));
            const war = warByClan.get(p.clan.tag);
            const me = war && myWarLine(war, p.tag, now());
            // minutesLeft <= 0: the war is over by the clock (the API can say inWar for a moment after the end).
            if (!me?.inWar || war.state !== 'inWar' || me.left === 0 || me.minutesLeft == null || me.minutesLeft <= 0) continue;
            const due = thresholds.filter((t) => me.minutesLeft <= t && !fired.has(keyOf(p.tag, war, t)));
            if (!due.length) continue;
            due.forEach((t) => fired.add(keyOf(p.tag, war, t)));
            try {
              await sendDM(user.id, `⚔️ **${p.name}**: ${me.left} attack${me.left === 1 ? '' : 's'} left in ${war.isCwl ? 'CWL' : 'war'} vs **${war.opponent?.name ?? '?'}**, ends in ${span(me.minutesLeft)}${whenText(now() + me.minutesLeft * 60e3)}.`);
              sent += 1;
            } catch (e) {
              if (permanentDm(e)) { log.warn(`Reminder not delivered: user ${user.id} does not accept DMs from the bot.`); dirty = true; continue; }
              due.forEach((t) => fired.delete(keyOf(p.tag, war, t))); // retry next pass
              throw e;
            }
          } catch (e) {
            if (e.status === 503) maintenance = true;
            else if (e.status !== 404 && e.status !== 403) log.warn('Reminder check failed:', e.message);
          }
        }
      }
      if (sent || dirty) { try { saveFired(fired); } catch (e) { log.warn('Could not save reminders:', e.message); } }
      return sent;
    } finally {
      running = false;
    }

    async function raidReminder(user, p) {
      try {
        if (!raidByClan.has(p.clan.tag)) raidByClan.set(p.clan.tag, (await coc.capitalRaids(p.clan.tag, 1))?.items?.[0] || null);
        const season = raidByClan.get(p.clan.tag);
        if (!season || season.state !== 'ongoing') return 0;
        const mins = raidMinutesLeft(season, now());
        const me = raidLine(season, p.tag);
        if (mins == null || mins <= 0 || me.left === 0) return 0;
        const due = raidThresholds.filter((t) => mins <= t && !fired.has(raidKey(p.tag, season, t)));
        if (!due.length) return 0;
        due.forEach((t) => fired.add(raidKey(p.tag, season, t)));
        try {
          await sendDM(user.id, `🏰 **${p.name}**: ${me.left} raid attack${me.left === 1 ? '' : 's'} left in **${p.clan.name}**'s raid weekend, ends in ${span(mins)}${whenText(now() + mins * 60e3)}.`);
          return 1;
        } catch (e) {
          if (permanentDm(e)) { log.warn(`Raid reminder not delivered: user ${user.id} does not accept DMs from the bot.`); dirty = true; return 0; }
          due.forEach((t) => fired.delete(raidKey(p.tag, season, t)));
          throw e;
        }
      } catch (e) {
        if (e.status === 503) throw e;
        if (e.status !== 404 && e.status !== 403) log.warn('Raid reminder failed:', e.message);
        return 0;
      }
    }
  };
}

// The clan's live war: the regular war, or during CWL the current league round.
// includePrep: also return a CWL round that is still in preparation (for the base-call board).
async function liveWar(coc, clanTag, { includePrep = false } = {}) {
  try {
    const w = await coc.clanWar(clanTag);
    if (w.state && w.state !== 'notInWar') return w;
  } catch (e) {
    if (e.status !== 404 && e.status !== 403) throw e; // private war log: nothing to see
  }
  try {
    const group = await coc.leagueGroup(clanTag);
    if (group?.state === 'ended') return null; // league week over: no live round, skip the war fetches
    const wars = await clanCwlWars({ coc, group, clanTag, latestFirst: true });
    const live = wars.find((w) => w.state === 'inWar') || (includePrep ? wars.find((w) => w.state === 'preparation') : null);
    return live ? { ...live, isCwl: true } : null;
  } catch (e) {
    if (e.status === 404 || e.status === 403) return null; // not in CWL
    throw e;
  }
}

module.exports = { createReminders, liveWar, keyOf, raidKey, raidWeekendPossible, permanentDm, whenText };
