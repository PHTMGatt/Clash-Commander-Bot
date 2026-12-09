// War poll loop body: fetch the home clan's live war (regular war, or the CWL round during league
// week), save the snapshot, post threshold alerts, and hand the war to the tracker (matchup, feed,
// report). Kept out of index.js so it can be tested with stub clients (no Discord, no Clash API).
const { dueThresholds, alertEmbed, alertHeadline, alertKey, parseTime } = require('./war');
const { clanCwlWars } = require('./cwl');
const { displayTag } = require('./tags');

// Only these states carry attack data worth keeping for /war stats. Saving notInWar or the next
// war's preparation would overwrite the last war's results.
const SNAPSHOT_STATES = new Set(['inWar', 'warEnded', 'IN_WAR', 'WAR_ENDED']);

// Errors that mean "the API is unusable from here right now": maintenance, key/IP refused, network,
// and a rate limit that outlasted the client's own retries.
const OUTAGE = (status) => status === 503 || status === 403 || status === -1 || status === 429;
const MAX_BACKOFF_MS = 15 * 60e3;
// In the last hours of a known war the backoff is capped at two poll intervals: a 15-minute wait
// after the API comes back could otherwise swallow the 30-minute alert.
const NEAR_END_MS = 3 * 3600e3;

// What kind of trouble a failed poll is, for the owner notice (see notices.js):
//   key = the API refused the key or this IP (does not fix itself), network = no answer at all,
//   maintenance / busy (429) / http = the game's side (fixes itself).
function troubleKind(e) {
  if (e.status === 403 && /invalidIp|key|auth/i.test(`${e.reason} ${e.message}`)) return 'key';
  if (e.status === 403) return 'private'; // the home clan's war log is private
  if (e.status === -1) return 'network';
  if (e.status === 503) return 'maintenance';
  if (e.status === 429) return 'busy';
  return 'http';
}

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
//         fired?, saveFired?(set), tracker?, knownEnd?() -> ms of a war end saved before a restart, log?, now? }
function createWarPoller({ config, coc, state, sendTo, saveSnapshot, fired = new Set(), saveFired = () => {}, tracker = null, knownEnd = () => 0, log = console, now = () => Date.now() }) {
  let polling = false;
  // Backoff: after the second outage in a row the poll waits 2, 4, 8... poll intervals (max 15 min),
  // so a refused key or a dead network costs one call now and then instead of one every poll.
  let streak = 0;
  let resumeAt = 0;
  let down = false; // the whole API is unusable (not just this clan's war log)
  let trouble = null; // { kind, since } while polls keep failing; null after a good poll
  // End time of the last live war seen (ms), for the near-end backoff cap. Seeded from disk: a power cut
  // restarts the Pi before the router is back, and without the saved end the first polls after boot
  // would back off up to 15 minutes in the last hours of a war and could lose the 30-minute alert.
  let lastEnd = 0;
  try { lastEnd = Number(knownEnd()) || 0; } catch { lastEnd = 0; }
  const pollMs = (config.pollSeconds || 180) * 1000;

  async function pollWar() {
    if (!config.cocToken || !config.clanTag || polling) return;
    if (now() < resumeAt) return;
    polling = true;
    // The backoff counts from when this poll started: the client's own retries (timeouts, 5xx) move the
    // clock, and counting from after them made a two-interval wait miss its tick and last three.
    const startedAt = now();
    try {
      const war = await homeWar(coc, config.clanTag);
      state.lastPoll = { at: now(), ok: true, warState: war?.state || 'unknown', cwl: Boolean(war?.isCwl) };
      streak = 0; resumeAt = 0; down = false; trouble = null;
      if (war?.state === 'inWar' || war?.state === 'preparation') lastEnd = parseTime(war.endTime)?.getTime() || lastEnd;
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
        await sendTo(config.alertsChannelId, { content: alertHeadline(war, now()), embeds: [alertEmbed(war, { now: now(), threshold })], allowedMentions: { parse: [] } });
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
      const kind = troubleKind(e);
      down = e.status === 503 || e.status === -1 || e.status === 429 || kind === 'key';
      if (e.status !== 404) trouble = trouble?.kind === kind ? trouble : { kind, since: now() };
      if (OUTAGE(e.status)) {
        streak += 1;
        const cap = lastEnd && lastEnd > now() && lastEnd - now() < NEAR_END_MS ? 2 * pollMs : MAX_BACKOFF_MS;
        if (streak >= 2) resumeAt = startedAt + Math.min(cap, pollMs * 2 ** (streak - 1));
      } else if (e.status === 404) { streak = 0; resumeAt = 0; down = false; trouble = null; }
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
  // The failure that has lasted since `since` (null when the last poll worked), for owner notices.
  pollWar.trouble = () => trouble;
  return pollWar;
}

module.exports = { createWarPoller, homeWar, troubleKind, SNAPSHOT_STATES, MAX_BACKOFF_MS, NEAR_END_MS };
