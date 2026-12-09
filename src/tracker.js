// Home-clan war tracker: what the bot posts by itself over one war, on top of the threshold alerts.
//   - matchup card once per war (preparation day, or the first two hours of battle day)
//   - live attack feed: one batched card per poll with the attacks since the last card (only when
//     WAR_FEED_CHANNEL_ID is set)
//   - end-of-war report once per war, also for a CWL round that vanished from view when the next
//     round started (it is fetched again by its war tag)
// State lives in data/war_tracker.json, so a restart neither repeats a card nor floods the feed.
// Cards never ping (allowedMentions parse []). Regular wars and CWL rounds alike.
const { createJsonStore } = require('./store');
const { warId, parseTime } = require('./war');
const { matchupEmbed, matchupHeadline, feedEmbed, feedHeadline, reportEmbed, reportHeadline, newAttacksSince, maxOrder } = require('./intel');

const HOUR = 3600e3;
const KEEP_WARS = 20;
const LIVE = new Set(['preparation', 'inWar', 'warEnded']);

const homeOnlyHeroTotal = (p) => (p?.heroes || []).filter((h) => (h.village || 'home') === 'home').reduce((s, h) => s + (h.level || 0), 0);

// deps: { config: { clanTag, reportChannelId, feedChannelId, warReports }, coc, sendTo, file,
//         loadSnapshot?() -> last saved war or null, log?, now?, readHeroes? }
function createWarTracker({ config, coc, sendTo, file, loadSnapshot = () => null, log = console, now = () => Date.now(), readHeroes = true }) {
  const store = createJsonStore(file, () => ({ wars: {} }), { log });
  store.data.wars ||= {};
  const wars = store.data.wars;
  const lastSeen = new Map(); // war id -> last war object seen this run (memory only)
  const quiet = { allowedMentions: { parse: [] } };

  const reportsOn = () => config.warReports !== false && Boolean(config.reportChannelId);

  async function heroesFor(war) {
    const tags = [...(war.clan?.members || []), ...(war.opponent?.members || [])].map((m) => m.tag).filter(Boolean).slice(0, 100);
    const out = {};
    for (let i = 0; i < tags.length; i += 5) {
      const batch = await Promise.all(tags.slice(i, i + 5).map((t) => coc.player(t).then((p) => [t, homeOnlyHeroTotal(p)], (e) => (e.status === 503 ? Promise.reject(e) : null))));
      for (const x of batch) if (x) out[x[0]] = x[1];
    }
    return out;
  }

  function trim() {
    const ids = Object.keys(wars).sort((a, b) => (wars[a].firstSeen || 0) - (wars[b].firstSeen || 0));
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_WARS))) { delete wars[id]; lastSeen.delete(id); }
  }

  // A war we were following is no longer the current one: post its report from the final data.
  async function finalize(id, entry, post) {
    let war = null;
    let final = true;
    try {
      if (entry.warTag && typeof coc.cwlWar === 'function') {
        const w = await coc.cwlWar(entry.warTag);
        war = w?.clan?.tag === entry.clanSide ? w : { ...w, clan: w.opponent, opponent: w.clan };
        war.isCwl = true;
      }
    } catch (e) {
      if (e.status === 503 || e.status === -1) return false; // try again next poll
    }
    if (!war || war.state !== 'warEnded') {
      war = lastSeen.get(id) || null;
      if (!war) { const s = loadSnapshot(); if (s && warId(config.clanTag, s) === id) war = s; }
      final = war?.state === 'warEnded';
    }
    const end = parseTime(war?.endTime)?.getTime() ?? null;
    // Out of view but not over yet (the API said notInWar for a poll, or another league round took its
    // place): keep waiting, on preparation day too. It is either seen again and reported normally, or
    // closed once its end time has passed: with a report from the last data, or without one if it was
    // only ever seen on preparation day (there is nothing to report).
    if (war && end !== null && end > now() + 10 * 60e3) return false;
    entry.reported = true;
    // Only a war that really reached battle day and is over (or ends within minutes of the last poll).
    if (!war || war.state === 'preparation' || end === null) return true;
    if (!post || !reportsOn() || now() - end > 24 * HOUR) return true;
    await sendTo(config.reportChannelId, { content: reportHeadline({ ...war, state: 'warEnded' }, { final }), embeds: [reportEmbed({ ...war, state: 'warEnded' }, { final })], ...quiet });
    return true;
  }

  // Called with the home clan's live war each poll. post=false (alerts off) still advances the
  // feed position, so turning alerts back on never floods the channel with old attacks.
  async function observe(war, { post = true } = {}) {
    const before = JSON.stringify(wars);
    const current = war && LIVE.has(war.state) ? warId(config.clanTag, war) : null;
    try {
      for (const [id, entry] of Object.entries(wars)) {
        if (id === current || entry.reported) continue;
        try { await finalize(id, entry, post); } catch (e) { entry.reported = false; log.warn('War report failed:', e.message); }
      }
      if (!current) return;
      const t = now();
      const start = parseTime(war.startTime)?.getTime() ?? t;
      const end = parseTime(war.endTime)?.getTime() ?? null;
      let entry = wars[current];
      if (!entry) {
        entry = wars[current] = {
          firstSeen: t, endTime: war.endTime || null, warTag: war.warTag || null, clanSide: war.clan?.tag || null,
          // First sight well into battle day (new install): start the feed from now, not with every
          // attack so far. Within 30 minutes of the start (e.g. a CWL round that just began) catch up.
          lastOrder: war.state === 'preparation' || (war.state === 'inWar' && t - start < HOUR / 2) ? 0 : maxOrder(war),
          matchup: !(war.state === 'preparation' || (war.state === 'inWar' && t - start < 2 * HOUR)),
          reported: war.state === 'warEnded' && end !== null && t - end > 6 * HOUR,
        };
        trim();
      }
      entry.endTime = war.endTime || entry.endTime;
      lastSeen.set(current, war);

      // Each card is its own step: a channel that refuses one card (missing access, Discord 5xx) must
      // not hold back the others. The first failure is rethrown at the end so the poller logs it, and
      // the failed card is retried next poll.
      let failed = null;
      const step = async (fn) => { try { await fn(); } catch (e) { failed ??= e; } };

      // A matchup that could not go out in time (Discord refused it, the bot was down) is dropped
      // once battle day is two hours old: a "plan your first hit" card is noise by then.
      if (!entry.matchup && war.state !== 'preparation' && t - start >= 2 * HOUR) entry.matchup = true;
      if (!entry.matchup) {
        await step(async () => {
          if (post && reportsOn()) {
            if (readHeroes && !entry.heroes && typeof coc.player === 'function') {
              try { entry.heroes = await heroesFor(war); } catch { entry.heroes = null; }
            }
            await sendTo(config.reportChannelId, { content: matchupHeadline(war, t), embeds: [matchupEmbed(war, { heroes: entry.heroes || null })], ...quiet });
          }
          entry.matchup = true;
        });
      }

      if (war.state === 'inWar' || war.state === 'warEnded') {
        await step(async () => {
          const fresh = newAttacksSince(war, entry.lastOrder);
          if (fresh.length) {
            if (post && config.feedChannelId) await sendTo(config.feedChannelId, { content: feedHeadline(war, fresh), embeds: [feedEmbed(war, fresh)], ...quiet });
            entry.lastOrder = Math.max(entry.lastOrder, ...fresh.map((a) => a.order));
          }
        });
      }

      if (war.state === 'warEnded' && !entry.reported) {
        await step(async () => {
          if (post && reportsOn()) await sendTo(config.reportChannelId, { content: reportHeadline(war), embeds: [reportEmbed(war)], ...quiet });
          entry.reported = true;
        });
      }
      if (failed) throw failed;
    } finally {
      if (JSON.stringify(wars) !== before) {
        try { store.save(); } catch (e) { log.warn('Could not save the war tracker:', e.message); }
      }
    }
  }

  // Stored hero totals for a war (read at its start), for /war matchup.
  const heroes = (war) => wars[warId(config.clanTag, war)]?.heroes || null;

  // The latest end (ms) of a war still being followed (not yet reported), from the saved state, so
  // the poller knows a war is near its end right after a restart, before the API answers again.
  function knownEnd() {
    let best = 0;
    for (const entry of Object.values(wars)) {
      if (entry.reported) continue;
      const end = parseTime(entry.endTime)?.getTime();
      if (end && end > best) best = end;
    }
    return best;
  }

  return { observe, heroes, wars, knownEnd };
}

module.exports = { createWarTracker, homeOnlyHeroTotal };
