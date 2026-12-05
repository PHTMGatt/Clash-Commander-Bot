// The bot without Discord's gateway: storage, polling, reminders, trackers and command handling.
// index.js plugs in the real Discord client; tests and `npm run smoke` plug in fakes.
const fs = require('fs');
const path = require('path');
const { createWarPoller } = require('./poller');
const { loadFired, saveFired } = require('./fired');
const commands = require('./commands');
const { createLinks } = require('./links');
const { createReminders } = require('./reminders');
const { createGamesTracker } = require('./games');
const { createCalls } = require('./calls');
const { writeHeartbeat } = require('./health');
const { readJsonSafe, writeJsonAtomic } = require('./store');
const { createOnboarding } = require('./onboarding');
const { createBoards } = require('./boards');

const GAMES_SAMPLE_MS = 15 * 60e3;
const HOUR = 3600e3;

// deps: { config, coc, sendTo(channelId, payload), sendDM(userId, content), log?, now? }
function createApp({ config, coc, sendTo, sendDM, editMessage = async () => {}, log = console, now = () => Date.now() }) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const file = (name) => path.join(config.dataDir, name);

  const settingsFile = file('settings.json');
  const settings = { alertsEnabled: true, ...(readJsonSafe(settingsFile, {}, { log }) || {}) };
  const state = { alertsEnabled: settings.alertsEnabled !== false };
  const saveSettings = (patch) => writeJsonAtomic(settingsFile, Object.assign(settings, patch));

  const links = createLinks(file('links.json'));
  const games = createGamesTracker(file('games.json'), { schedule: config.gamesSchedule, log });
  const calls = createCalls(file('calls.json'), { log, now });
  const onboarding = createOnboarding({ coc, links, config, now, log });
  const boards = createBoards({ coc, config, settings, saveSettings, sendTo, editMessage, log, now });

  const alertsFile = file('alerts_sent.json');
  const pollWar = createWarPoller({
    config, coc, state, sendTo, log, now,
    saveSnapshot: (war) => writeJsonAtomic(commands.snapshotFile(config), war),
    fired: loadFired(alertsFile),
    saveFired: (fired) => saveFired(alertsFile, fired),
  });

  const remindFile = file('reminders_sent.json');
  const remind = createReminders({
    coc, links, sendDM, log, now,
    fired: loadFired(remindFile),
    saveFired: (f) => saveFired(remindFile, f),
  });

  // Clan Games: sample every linked account from two days before the event until just after it.
  let lastGamesSample = 0;
  async function sampleGames() {
    const t = now();
    const w = games.window(t);
    const near = w.active || (!w.ended && w.start - t < 48 * HOUR) || (w.ended && t - w.end < 2 * HOUR);
    if (!near || t - lastGamesSample < GAMES_SAMPLE_MS) return 0;
    lastGamesSample = t;
    let n = 0;
    for (const { tag } of links.allAccounts()) {
      try {
        if (games.observe(await coc.player(tag), t)) n += 1;
      } catch (e) {
        if (e.status === 503) break; // maintenance: try again next pass
        if (e.status !== 404) log.warn('Clan Games sample failed:', e.message);
      }
    }
    return n;
  }

  let ticking = null;
  let stopped = false;
  // One pass of everything periodic. Never throws; never overlaps itself.
  function tick() {
    if (stopped) return Promise.resolve();
    if (ticking) return ticking;
    ticking = (async () => {
      try {
        await pollWar();
        if (config.cocToken) {
          await remind().catch((e) => log.warn('Reminders failed:', e.message));
          await sampleGames().catch((e) => log.warn('Clan Games sampling failed:', e.message));
          await boards.refresh().catch((e) => log.warn('Board refresh failed:', e.message));
        }
        writeHeartbeat(config.dataDir, now()); // read by `npm run health` (systemd/Docker health check)
      } catch (e) {
        log.error('Tick failed:', e);
      } finally {
        ticking = null;
      }
    })();
    return ticking;
  }

  const ctx = { config, coc, state, sendTo, links, games, calls, saveSettings, now, boards };
  return {
    state, links, games, calls, tick, boards, onboarding,
    // Buttons and modals (onboarding). Unknown ids are ignored; errors never escape.
    handleComponent: (interaction) => onboarding.handle(interaction).catch((e) => { log.error('Component failed:', e); return true; }),
    definitions: commands.definitions,
    handle: (interaction) => commands.handle(interaction, ctx),
    // Stop taking ticks and wait (bounded) for the one in flight. Every write is already atomic,
    // so there is nothing to flush.
    async stop(timeoutMs = 8000) {
      stopped = true;
      if (ticking) await Promise.race([ticking, new Promise((r) => setTimeout(r, timeoutMs))]);
    },
  };
}

module.exports = { createApp };
