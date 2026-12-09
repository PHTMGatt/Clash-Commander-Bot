// Owner notices: the bot fixes what it can by itself (retries, backoff, resuming after maintenance).
// For the few problems it cannot fix, it tells the bot owner (OWNER_IDS, or the application owner)
// ONCE by DM, in plain words, with the next action; and once more, briefly, when it works again.
// Nothing is repeated across restarts: what was told is kept in settings.json.
//
// A problem is only told after it has lasted `after` ms (a blip that fixes itself is not news).
// A DM that cannot be delivered (Discord down too) is tried again on the next pass.
const { headline } = require('./style');

const MIN = 60e3;

// Problems the bot cannot solve itself, and what the owner should do.
const PROBLEMS = {
  key: {
    after: 10 * MIN,
    text: (mins) => `🔧 Clash Commander needs you: the Clash API has refused the bot's key for ${mins} minutes (the key does not allow this machine's IP address, or it was revoked). War alerts, reminders and boards are paused.\n**Do this:** at developer.clashofclans.com make a key for this machine's public IP, put it in COC_TOKEN in .env, and restart the bot (on the Pi: \`sudo systemctl restart clash-commander\`). I will tell you when it works again.`,
    fixed: '✅ Clash Commander: the Clash API accepts the key again. Alerts and reminders are back on. Nothing else to do.',
  },
  network: {
    after: 45 * MIN,
    text: (mins) => `🔧 Clash Commander has not reached the Clash API for ${mins} minutes (no answer at all). Alerts and reminders are paused and resume by themselves when it answers.\n**Do this:** check the internet connection of the machine the bot runs on. If the game itself is down for everyone, there is nothing to do.`,
    fixed: '✅ Clash Commander reaches the Clash API again. Alerts and reminders are back on. Nothing else to do.',
  },
  private: {
    after: 30 * MIN,
    text: (mins) => `🔧 Clash Commander cannot read the home clan's war for ${mins} minutes: the clan's war log is private, so there are no war alerts, matchup or reports.\n**Do this:** in game, a leader or co-leader sets Clan Settings > War Log to Public.`,
    fixed: '✅ Clash Commander can read the home clan\'s war again. War alerts are back on. Nothing else to do.',
  },
};

// Discord errors on a channel post that retrying cannot fix until someone changes the server.
const CHANNEL_CODES = { 50001: 'the bot cannot see that channel (Missing Access)', 50013: 'the bot lacks a permission there (Missing Permissions)', 10003: 'that channel no longer exists (Unknown Channel)' };
const channelCode = (e) => [e?.code, e?.rawError?.code].find((c) => CHANNEL_CODES[c]) ?? null;

// deps: { ownerIds() -> [ids], sendDM(userId, content), settings, saveSettings(patch), log, now }
function createNotices({ ownerIds = () => [], sendDM, settings, saveSettings, log = console, now = () => Date.now() }) {
  const told = () => settings.ownerNotices || {};
  const save = (next) => { try { saveSettings({ ownerNotices: next }); } catch (e) { log.warn('Could not save owner notices:', e.message); } };
  let warnedNoOwner = false;

  async function dm(text) {
    const ids = ownerIds() || [];
    if (!ids.length) {
      if (!warnedNoOwner) log.warn(`No bot owner to tell (set OWNER_IDS): ${text.split('\n')[0]}`);
      warnedNoOwner = true;
      return true; // nobody to tell: do not retry every pass
    }
    let ok = false;
    for (const id of ids) {
      try { await sendDM(id, text); ok = true; } catch (e) { log.warn(`Owner notice not delivered to ${id}:`, e.message); }
    }
    return ok;
  }

  // A problem that has lasted since `since`. Tells the owner once it has lasted long enough.
  async function problem(key, { since = now(), after = 0, text }) {
    if (told()[key]) return false;
    if (now() - since < after) return false;
    if (!(await dm(text))) return false; // try again next pass
    save({ ...told(), [key]: { since, at: now() } });
    log.warn(`Owner told: ${headline(text)}`);
    return true;
  }

  // The problem is gone. If the owner was told about it, say it is fixed (once).
  async function resolved(key, fixedText) {
    if (!told()[key]) return false;
    const rest = { ...told() };
    delete rest[key];
    save(rest);
    if (fixedText) await dm(fixedText);
    return true;
  }

  // Called after every war poll with the poller's current trouble ({ kind, since } or null).
  async function fromPoll(trouble) {
    for (const kind of Object.keys(PROBLEMS)) {
      if (trouble?.kind === kind) {
        const p = PROBLEMS[kind];
        await problem(`api:${kind}`, { since: trouble.since, after: p.after, text: p.text(Math.max(1, Math.round((now() - trouble.since) / MIN))) });
      } else if (!trouble) {
        // Only a good poll proves it is fixed; another kind of failure (maintenance) proves nothing.
        await resolved(`api:${kind}`, PROBLEMS[kind].fixed);
      }
    }
  }

  // Wraps sendTo: a channel Discord refuses for good is told to the owner once; a later post that
  // goes through closes it. The error is still thrown, so the caller retries the post next pass.
  function guardSend(sendTo, label = (id) => `<#${id}>`) {
    return async (channelId, payload) => {
      let msg;
      try {
        msg = await sendTo(channelId, payload);
      } catch (e) {
        const code = channelCode(e);
        if (code) {
          await problem(`channel:${channelId}`, {
            text: `🔧 Clash Commander cannot post in ${label(channelId)}: ${CHANNEL_CODES[code]}. The post is kept and goes out as soon as it can (alerts only while they are still useful).\n**Do this:** give Clash Commander View Channel, Send Messages and Embed Links in that channel, or point the setting in .env (WAR_ALERTS_CHANNEL_ID, WAR_REPORT_CHANNEL_ID, WAR_FEED_CHANNEL_ID) at a channel it can use.`,
          }).catch(() => {});
        }
        throw e;
      }
      if (told()[`channel:${channelId}`]) await resolved(`channel:${channelId}`, `✅ Clash Commander can post in ${label(channelId)} again. Nothing else to do.`).catch(() => {});
      return msg;
    };
  }

  return { problem, resolved, fromPoll, guardSend, told };
}

module.exports = { createNotices, PROBLEMS, CHANNEL_CODES, channelCode };
