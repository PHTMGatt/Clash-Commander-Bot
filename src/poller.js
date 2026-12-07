// War poll loop body: fetch the current war, save the snapshot, post threshold alerts.
// Kept out of index.js so it can be tested with stub clients (no Discord, no Clash API).
const { dueThresholds, alertEmbed, alertKey } = require('./war');

// Only these states carry attack data worth keeping for /war stats. Saving notInWar or the next
// war's preparation would overwrite the last war's results.
const SNAPSHOT_STATES = new Set(['inWar', 'warEnded', 'IN_WAR', 'WAR_ENDED']);

// deps: { config, coc, state: { alertsEnabled, lastPoll? }, sendTo(channelId, payload), saveSnapshot(war), fired?, saveFired?(set), log? }
function createWarPoller({ config, coc, state, sendTo, saveSnapshot, fired = new Set(), saveFired = () => {}, log = console, now = () => Date.now() }) {
  let polling = false;
  return async function pollWar() {
    if (!state.alertsEnabled || !config.cocToken || !config.clanTag || polling) return;
    polling = true;
    try {
      const war = await coc.currentWar();
      state.lastPoll = { at: now(), ok: true, warState: war?.state || 'unknown' };
      if (SNAPSHOT_STATES.has(war?.state)) saveSnapshot(war);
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
      // Maintenance can last an hour and a refused key lasts until someone fixes it: say each problem
      // once (and again only after it changes or a good poll), not every few minutes in the journal.
      const repeat = previousError !== null && previousError === state.lastPoll.error;
      if (e.status === 404 || repeat) return;
      if (e.status === 503) log.warn('Clash of Clans is in maintenance; polling continues quietly.');
      else log.warn('War poll failed:', e.message);
    } finally {
      polling = false;
    }
  };
}

module.exports = { createWarPoller, SNAPSHOT_STATES };
