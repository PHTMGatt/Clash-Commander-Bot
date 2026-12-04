// Personal attack reminders by DM, in whatever clan each linked account is in today.
// Regular wars and CWL. One DM per account per war per threshold (deduped across restarts by `fired`).
const { myWarLine } = require('./player');
const { clanCwlWars } = require('./cwl');

const keyOf = (tag, war, t) => `me:${tag}:${war.startTime || war.preparationStartTime || 'x'}:${t}`;

function createReminders({ coc, links, sendDM, fired, saveFired = () => {}, thresholds = [120, 30], log = console, now = () => Date.now() }) {
  let running = false;
  return async function remindOnce() {
    if (running) return 0;
    running = true;
    let sent = 0;
    const warByClan = new Map(); // one fetch per clan per pass
    try {
      for (const user of links.reminderUsers()) {
        for (const tag of user.tags) {
          try {
            const p = await coc.player(tag);
            if (!p.clan?.tag) continue;
            if (!warByClan.has(p.clan.tag)) warByClan.set(p.clan.tag, await liveWar(coc, p.clan.tag));
            const war = warByClan.get(p.clan.tag);
            const me = war && myWarLine(war, p.tag, now());
            if (!me?.inWar || war.state !== 'inWar' || me.left === 0 || me.minutesLeft == null) continue;
            const due = thresholds.filter((t) => me.minutesLeft <= t && !fired.has(keyOf(p.tag, war, t)));
            if (!due.length) continue;
            due.forEach((t) => fired.add(keyOf(p.tag, war, t)));
            const h = Math.floor(me.minutesLeft / 60), m = me.minutesLeft % 60;
            try {
              await sendDM(user.id, `⚔️ **${p.name}**: ${me.left} attack${me.left === 1 ? '' : 's'} left in ${war.isCwl ? 'CWL' : 'war'} vs **${war.opponent?.name ?? '?'}**, ends in ${h}h ${m}m.`);
              sent += 1;
            } catch (e) {
              due.forEach((t) => fired.delete(keyOf(p.tag, war, t))); // retry next pass
              throw e;
            }
          } catch (e) {
            if (e.status !== 404 && e.status !== 403) log.warn('Reminder check failed:', e.message);
          }
        }
      }
      if (sent) { try { saveFired(fired); } catch (e) { log.warn('Could not save reminders:', e.message); } }
      return sent;
    } finally {
      running = false;
    }
  };
}

// The clan's live war: the regular war, or during CWL the current league round.
async function liveWar(coc, clanTag) {
  try {
    const w = await coc.clanWar(clanTag);
    if (w.state && w.state !== 'notInWar') return w;
  } catch (e) {
    if (e.status !== 404 && e.status !== 403) throw e; // private war log: nothing to see
  }
  try {
    const group = await coc.leagueGroup(clanTag);
    const wars = await clanCwlWars({ coc, group, clanTag, latestFirst: true });
    const live = wars.find((w) => w.state === 'inWar');
    return live ? { ...live, isCwl: true } : null;
  } catch (e) {
    if (e.status === 404 || e.status === 403) return null; // not in CWL
    throw e;
  }
}

module.exports = { createReminders, liveWar, keyOf };
