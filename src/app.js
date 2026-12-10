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
const { createWarTracker } = require('./tracker');
const { raidSummary, raidHeadline } = require('./raids');
const { createNotices } = require('./notices');
const { parseTime } = require('./war');
const { displayTag } = require('./tags');

const GAMES_SAMPLE_MS = 15 * 60e3;
const HOUR = 3600e3;
const RAID_CHECK_MS = 30 * 60e3;

// deps: { config, coc, sendTo(channelId, payload), sendDM(userId, content), editMessage?, gateway?, log?, now? }
// gateway(): true while the Discord connection is up (recorded in the heartbeat for `npm run health`).
function createApp({ config, coc, sendTo: rawSendTo, sendDM, editMessage = async () => {}, gateway = null, log = console, now = () => Date.now() }) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const file = (name) => path.join(config.dataDir, name);

  const settingsFile = file('settings.json');
  const settings = { alertsEnabled: true, ...(readJsonSafe(settingsFile, {}, { log }) || {}) };
  const state = { alertsEnabled: settings.alertsEnabled !== false };
  const saveSettings = (patch) => writeJsonAtomic(settingsFile, Object.assign(settings, patch));

  // What the bot cannot fix by itself goes to the bot owner once, by DM (see notices.js). Every
  // channel post goes through guardSend, so a channel Discord refuses for good is reported once.
  const notices = createNotices({ ownerIds: () => config.ownerIds || [], sendDM, settings, saveSettings, log, now });
  const sendTo = notices.guardSend(rawSendTo);

  const links = createLinks(file('links.json'));
  const games = createGamesTracker(file('games.json'), { schedule: config.gamesSchedule, log });
  const calls = createCalls(file('calls.json'), { log, now });
  const onboarding = createOnboarding({ coc, links, config, now, log });
  const boards = createBoards({ coc, config, settings, saveSettings, sendTo, editMessage, log, now });

  const snapshotFile = commands.snapshotFile(config);
  const tracker = createWarTracker({
    config, coc, sendTo, log, now,
    file: file('war_tracker.json'),
    loadSnapshot: () => readJsonSafe(snapshotFile, null, { log }),
  });

  const alertsFile = file('alerts_sent.json');
  const pollWar = createWarPoller({
    config, coc, state, sendTo, log, now, tracker,
    knownEnd: () => tracker.knownEnd(),
    saveSnapshot: (war) => writeJsonAtomic(snapshotFile, war),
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

  // Raid weekend summary for the home clan, posted once after the weekend ends (Monday 07:00 UTC):
  // loot, top raiders, unused attacks and who never raided. Checked every 30 minutes on Mon/Tue only.
  let lastRaidCheck = 0;
  async function raidWeekendReport() {
    if (!config.clanTag || config.warReports === false || !config.reportChannelId || !state.alertsEnabled) return 0;
    const t = now();
    const d = new Date(t);
    if (!((d.getUTCDay() === 1 && d.getUTCHours() >= 7) || d.getUTCDay() === 2)) return 0;
    if (t - lastRaidCheck < RAID_CHECK_MS) return 0;
    lastRaidCheck = t;
    const home = displayTag(config.clanTag);
    const season = (await coc.capitalRaids(home, 1))?.items?.[0];
    if (!season || season.state !== 'ended' || settings.raidReported === season.startTime) return 0;
    const end = parseTime(season.endTime);
    if (!end || t - end.getTime() > 36 * HOUR) { saveSettings({ raidReported: season.startTime }); return 0; }
    const clan = await coc.clan(home).catch(() => null);
    const clanMembers = clan?.memberList || [];
    await sendTo(config.reportChannelId, { content: raidHeadline({ season, clanMembers }), embeds: [raidSummary({ season, clanName: clan?.name, clanMembers, now: t })], allowedMentions: { parse: [] } });
    saveSettings({ raidReported: season.startTime });
    return 1;
  }

  // Discord gateway up/down, for the heartbeat: since when has it been down?
  let gatewayDownSince = null;
  function gatewayState() {
    if (typeof gateway !== 'function') return null;
    let up = false;
    try { up = Boolean(gateway()); } catch { up = false; }
    if (up) gatewayDownSince = null;
    else gatewayDownSince ??= now();
    return { up, downSince: gatewayDownSince };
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
        // A problem only the owner can fix (refused key, private war log, no network for long): told once.
        if (config.cocToken && config.clanTag) await notices.fromPoll(pollWar.trouble()).catch((e) => log.warn('Owner notice failed:', e.message));
        // While the API is down for everyone (maintenance, refused key/IP, no network) the other jobs
        // would only queue failing calls and timeouts; they resume with the first good war poll.
        if (config.cocToken && !pollWar.outage()) {
          await remind().catch((e) => log.warn('Reminders failed:', e.message));
          await sampleGames().catch((e) => log.warn('Clan Games sampling failed:', e.message));
          await boards.refresh().catch((e) => log.warn('Board refresh failed:', e.message));
          await raidWeekendReport().catch((e) => { if (e.status !== 503) log.warn('Raid weekend summary failed:', e.message); });
        }
        // Read by `npm run health` (systemd/Docker health check).
        writeHeartbeat(config.dataDir, now(), { gateway: gatewayState(), api: pollWar.outage() ? 'down' : 'ok' });
      } catch (e) {
        log.error('Tick failed:', e);
      } finally {
        ticking = null;
      }
    })();
    return ticking;
  }

  const ctx = { config, coc, state, sendTo, links, games, calls, saveSettings, now, boards, tracker };
  return {
    state, links, games, calls, tick, boards, onboarding, tracker, raidWeekendReport, notices,
    // Buttons and modals (onboarding). Unknown ids are ignored; errors never escape.
    handleComponent: (interaction) => onboarding.handle(interaction).catch((e) => { log.error('Component failed:', e); return true; }),
    definitions: commands.definitions,
    handle: (interaction) => commands.handle(interaction, ctx),
    // Tag suggestions while typing. Never throws.
    autocomplete: (interaction) => require('./companion').autocomplete(interaction, ctx).catch(() => false),
    // Stop taking ticks and wait (bounded) for the one in flight. Every write is already atomic,
    // so there is nothing to flush.
    async stop(timeoutMs = 8000) {
      stopped = true;
      if (ticking) await Promise.race([ticking, new Promise((r) => setTimeout(r, timeoutMs))]);
    },
  };
}

module.exports = { createApp };
