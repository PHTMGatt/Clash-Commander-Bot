// Process-level pieces of the 24/7 bot, kept out of index.js so they can be tested without Discord:
// the Discord client options, the poll loop and the graceful shutdown.
const { GatewayIntentBits } = require('discord.js');

// Guilds is the only intent the bot needs (slash commands, buttons, channel posts).
// allowedMentions parse [] is the default for EVERY message, reply and edit: a player name such as
// "@everyone" or a role mention inside a card can never ping anyone.
function clientOptions() {
  return {
    intents: [GatewayIntentBits.Guilds],
    allowedMentions: { parse: [], repliedUser: false },
  };
}

// The periodic tick. start() is idempotent: a second ready event (a full gateway re-identify after a
// long outage) must never start a second timer, or every alert and reminder would be checked twice.
function createPollLoop({ tick, everyMs, setIntervalImpl = setInterval, clearIntervalImpl = clearInterval }) {
  let timer = null;
  return {
    start() {
      if (timer) return false;
      tick();
      timer = setIntervalImpl(() => tick(), everyMs);
      return true;
    },
    stop() {
      if (timer) clearIntervalImpl(timer);
      timer = null;
    },
    get running() { return Boolean(timer); },
  };
}

// Graceful shutdown for systemd (SIGTERM on stop/restart/reboot) and Ctrl+C (SIGINT).
// Order: stop new ticks, let the tick in flight finish (bounded), log out of Discord, exit.
// A hung step is cut off by the hard timer so systemd never has to SIGKILL us.
function createShutdown({ stopLoop, app, client, exit = (c) => process.exit(c), log = console, hardMs = 12000 }) {
  let closing = null;
  return function shutdown(signal, code = 0) {
    if (closing) return closing;
    log.log(`${signal}: shutting down`);
    const hard = setTimeout(() => exit(code || 1), hardMs);
    hard.unref?.();
    closing = (async () => {
      try { stopLoop(); } catch { /* keep going */ }
      try { await app.stop(); } catch { /* keep going */ }
      try { await client.destroy(); } catch { /* keep going */ }
      clearTimeout(hard);
      exit(code);
    })();
    return closing;
  };
}

// Gateway watchdog. discord.js reconnects by itself, but a connection that stays down for a long
// time (a stuck resume after a network change on the Pi) never comes back without a fresh process.
// After `limitMs` of continuous downtime it calls onStuck once (index.js exits with code 1, and
// systemd's Restart=always starts a clean copy). Short drops reset the clock.
function createWatchdog({ isUp, onStuck, limitMs = 15 * 60e3, everyMs = 60e3, now = () => Date.now(), setIntervalImpl = setInterval, clearIntervalImpl = clearInterval }) {
  let downSince = null;
  let timer = null;
  let fired = false;
  function check() {
    let up = false;
    try { up = Boolean(isUp()); } catch { up = false; }
    if (up) { downSince = null; return false; }
    downSince ??= now();
    if (!fired && now() - downSince >= limitMs) { fired = true; onStuck(now() - downSince); return true; }
    return false;
  }
  return {
    check,
    start() { if (!timer) { timer = setIntervalImpl(check, everyMs); timer.unref?.(); } },
    stop() { if (timer) clearIntervalImpl(timer); timer = null; },
  };
}

module.exports = { clientOptions, createPollLoop, createShutdown, createWatchdog };
