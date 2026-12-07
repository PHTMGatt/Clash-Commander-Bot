// War poll loop body: fetch the home clan's live war (regular war, or the CWL round during league
// week), save the snapshot, post threshold alerts, and hand the war to the tracker (matchup, feed,
// report). Kept out of index.js so it can be tested with stub clients (no Discord, no Clash API).
const { dueThresholds, alertEmbed, alertKey } = require('./war');
const { clanCwlWars } = require('./cwl');
const { displayTag } = require('./tags');

// Only these states carry attack data worth keeping for /war stats. Saving notInWar or the next
// war's preparation would overwrite the last war's results.
const SNAPSHOT_STATES = new Set(['inWar', 'warEnded', 'IN_WAR', 'WAR_ENDED']);

// Errors that mean "the API is unusable from here right now": maintenance, key/IP refused, network.
const OUTAGE = (status) => status === 503 || status === 403 || status === -1;
const MAX_BACKOFF_MS = 15 * 60e3;

// The home clan's live war. During CWL week /currentwar says notInWar; the live (or, before the
// first battle day, preparation) league round is returned instead, marked isCwl with its warTag.
async function homeWar(coc, clanTag) {
  const war = await coc.currentWar();
  if (war?.state && war.state !== 'notInWar') return war;
  if (typeof coc.leagueGroup !== 'function' || typeof coc.cwlWar !== 'function') return war;
  try {
    const tag = displayTag(clanTag);
    const group = await coc.leagueGroup(tag);
    // A finished league week stays listed for days: nothing live in it, so skip walking 7 rounds of
    // wars every poll (the tracker fetches the last round by its war tag for the report).
    if (group?.state === 'ended') return war;
    const wars = await clanCwlWars({ coc, group, clanTag: tag, latestFirst: true });
    const live = wars.find((w) => w.state === 'inWar') || wars.find((w) => w.state === 'preparation') || null;
    return live ? { ...live, isCwl: true } : war;
  } catch (e) {
    if (e.status === 404 || e.status === 403) return war; // not in CWL (or its log is private)
    throw e;
  }
}

// deps: { config, coc, state: { alertsEnabled, lastPoll? }, sendTo(channelId, payload), saveSnapshot(war),
//         fired?, saveFired?(set), tracker?, log?, now? }
function createWarPoller({ config, coc, state, sendTo, saveSnapshot, fired = new Set(), saveFired = () => {}, tracker = null, log = console, now = () => Date.now() }) {
  let polling = false;
  // Backoff: after the second outage in a row the poll waits 2, 4, 8... poll intervals (max 15 min),
  // so a refused key or a dead network costs one call now and then instead of one every poll.
  let streak = 0;
  let resumeAt = 0;
  let down = false; // the whole API is unusable (not just this clan's war log)
  const pollMs = (config.pollSeconds || 180) * 1000;

  async function pollWar() {
    if (!config.cocToken || !config.clanTag || polling) return;
    if (now() < resumeAt) return;
    polling = true;
    try {
      const war = await homeWar(coc, config.clanTag);
      state.lastPoll = { at: now(), ok: true, warState: war?.state || 'unknown', cwl: Boolean(war?.isCwl) };
      streak = 0; resumeAt = 0; down = false;
      if (SNAPSHOT_STATES.has(war?.state)) saveSnapshot(war);
      // Alerts off: keep polling (so /status and /war stats stay true) but post nothing.
      if (tracker) {
        try { await tracker.observe(war, { post: state.alertsEnabled }); } catch (e) { log.warn('War tracker failed:', e.message); }
      }
      if (!state.alertsEnabled) return;
      const due = dueThresholds({ war, clanTag: config.clanTag, thresholds: config.alertMinutes, fired, now: now() });
      if (!due.length) return;
      if (!config.alertsChannelId) {
        log.warn('WAR_ALERTS_CHANNEL_ID not set: alerts due but nowhere to post.');
        return;
      }
      // Several thresholds can be due at once (bot started late or restarted mid-war): post one alert
      // for the closest threshold instead of a burst whose "720m left" title is already wrong.
      const threshold = Math.min(...due);
      try {
        await sendTo(config.alertsChannelId, { embeds: [alertEmbed(war, threshold)], allowedMentions: { parse: [] } });
      } catch (e) {
        // Not posted: un-mark these thresholds so the next poll retries instead of losing the alert.
        for (const t of due) fired.delete(alertKey(config.clanTag, war, t));
        throw e;
      }
      // Remember it on disk so a restart doesn't post it again.
      try {
        saveFired(fired);
      } catch (e) {
        log.warn('Could not save sent alerts:', e.message);
      }
    } catch (e) {
      // /status shows the last poll. A 404 is "no war", not a failure.
      const previousError = state.lastPoll?.ok === false ? state.lastPoll.error : null;
      state.lastPoll = e.status === 404
        ? { at: now(), ok: true, warState: 'notInWar' }
        : e.status === 503
          ? { at: now(), ok: false, error: 'game maintenance' }
          : { at: now(), ok: false, error: e.status > 0 ? `HTTP ${e.status}` : 'request failed' };
      // A private war log is also a 403, but only a refused key/IP means every other call fails too.
      down = e.status === 503 || e.status === -1 || (e.status === 403 && /invalidIp|key|auth/i.test(`${e.reason} ${e.message}`));
      if (OUTAGE(e.status)) {
        streak += 1;
        if (streak >= 2) resumeAt = now() + Math.min(MAX_BACKOFF_MS, pollMs * 2 ** (streak - 1));
      } else if (e.status === 404) { streak = 0; resumeAt = 0; down = false; }
      // Maintenance can last an hour and a refused key lasts until someone fixes it: say each problem
      // once (and again only after it changes or a good poll), not every few minutes in the journal.
      const repeat = previousError !== null && previousError === state.lastPoll.error;
      if (e.status === 404 || repeat) return;
      if (e.status === 503) log.warn('Clash of Clans is in maintenance; polling continues quietly.');
      else log.warn('War poll failed:', e.message);
    } finally {
      polling = false;
    }
  }
  // True while the API is known to be unusable (the app skips reminders and boards meanwhile).
  pollWar.outage = () => down;
  pollWar.backoff = () => ({ streak, resumeAt });
  return pollWar;
}

module.exports = { createWarPoller, homeWar, SNAPSHOT_STATES, MAX_BACKOFF_MS };
