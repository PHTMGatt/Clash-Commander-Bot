// `npm run preflight`: is this machine ready to run Clash Commander?
// Checks Node, the environment, the data folder, the slash-command payload and (unless --offline)
// that Discord and the Clash API accept the configured credentials.
// It reports "set / not set / looks wrong" only. It never prints a token, key or any part of one.
const fs = require('fs');
const path = require('path');

const SNOWFLAKE = /^\d{15,21}$/;
const DISCORD_API = 'https://discord.com/api/v10';

async function runPreflight({ env = process.env, offline = false, fetchImpl = fetch, nodeVersion = process.versions.node, out = console.log } = {}) {
  const results = [];
  const add = (level, name, detail) => { results.push({ level, name, detail }); out(`${{ ok: '✔', warn: '⚠', fail: '✖', skip: '•' }[level]} ${name}: ${detail}`); };

  // 1. Runtime
  const major = Number(String(nodeVersion).split('.')[0]);
  add(major >= 20 ? 'ok' : 'fail', 'Node.js', major >= 20 ? `v${nodeVersion}` : `v${nodeVersion} is too old; install Node 20 or newer`);

  // 2. Environment
  let config = null;
  try {
    config = require('./config').load(env);
    add('ok', 'Configuration', 'parsed');
  } catch (e) {
    add('fail', 'Configuration', e.message);
  }
  const discordToken = env.DISCORD_TOKEN || '';
  const cocToken = env.COC_TOKEN || '';
  if (!discordToken) add('fail', 'DISCORD_TOKEN', 'not set (Developer Portal > Clash Commander > Bot > Reset Token, put it in .env)');
  else if (discordToken.split('.').length !== 3 || /\s/.test(discordToken)) add('fail', 'DISCORD_TOKEN', 'set, but it does not look like a bot token (three parts separated by dots, no spaces or quotes)');
  else add('ok', 'DISCORD_TOKEN', 'set');
  if (!cocToken) add('warn', 'COC_TOKEN', 'not set: every Clash feature is off until it is (developer.clashofclans.com, key locked to this machine\'s public IP)');
  else if (cocToken.split('.').length !== 3 || /\s/.test(cocToken)) add('fail', 'COC_TOKEN', 'set, but it does not look like a Clash API key');
  else add('ok', 'COC_TOKEN', 'set');
  if (config) {
    add(config.clanTag ? 'ok' : 'skip', 'CLAN_TAG', config.clanTag ? 'set (home-clan /war and channel alerts on)' : 'not set (optional: only the home-clan tools need it)');
    for (const [key, label] of [['GUILD_ID', 'guildId'], ['WAR_ALERTS_CHANNEL_ID', 'alertsChannelId'], ['WAR_STATUS_CHANNEL_ID', 'statusChannelId'], ['WAR_STATS_CHANNEL_ID', 'statsChannelId'], ['BOT_COMMANDS_CHANNEL_ID', 'commandsChannelId'], ['WAR_FEED_CHANNEL_ID', 'feedChannelId'], ['WAR_REPORT_CHANNEL_ID', 'reportChannelId']]) {
      const v = config[label];
      if (v && !SNOWFLAKE.test(v)) add('fail', key, 'set, but it is not a Discord id (digits only; right-click > Copy ID)');
    }
    if (config.clanTag && !config.alertsChannelId) add('warn', 'WAR_ALERTS_CHANNEL_ID', 'not set: war alerts have nowhere to post');
    if (config.clanTag) {
      add('skip', 'War posts', `${config.warReports && config.reportChannelId ? 'matchup, war report and raid weekend summary on' : 'matchup, war report and raid weekend summary off'}${config.feedChannelId ? '; live attack feed on' : '; live attack feed off (set WAR_FEED_CHANNEL_ID to turn it on)'}`);
    }
    const rawOwners = String(env.OWNER_IDS || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (rawOwners.length !== config.ownerIds.length) add('fail', 'OWNER_IDS', 'contains something that is not a Discord user id');
    else add(config.ownerIds.length ? 'ok' : 'skip', 'OWNER_IDS', config.ownerIds.length ? `${config.ownerIds.length} owner id(s)` : 'not set: the Discord application\'s owner is used');

    // 3. Data folder: must exist (or be creatable) and be writable, or links and alert history are lost.
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      const probe = path.join(config.dataDir, `.preflight-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe);
      add('ok', 'Data folder', `writable (${path.resolve(config.dataDir)})`);
    } catch (e) {
      add('fail', 'Data folder', `not writable: ${e.code || e.message}`);
    }
  }

  // 4. Slash commands
  try {
    const { definitions } = require('./commands');
    const { validateCommands } = require('./validate');
    const errors = validateCommands(definitions);
    if (errors.length) add('fail', 'Slash commands', `${errors.length} problem(s): ${errors.slice(0, 3).join('; ')}`);
    else add('ok', 'Slash commands', `${definitions.length} commands, payload valid (${JSON.stringify(definitions).length} bytes)`);
  } catch (e) {
    add('fail', 'Slash commands', `could not build the payload: ${e.message}`);
  }

  // 5. Reachability
  if (offline) {
    add('skip', 'Network checks', 'skipped (--offline)');
  } else {
    const get = async (url, headers) => fetchImpl(url, { headers, signal: AbortSignal.timeout(10000) });
    try {
      const r = await get(`${DISCORD_API}/gateway`, {});
      add(r.ok ? 'ok' : 'fail', 'Discord reachable', r.ok ? 'yes' : `HTTP ${r.status}`);
    } catch {
      add('fail', 'Discord reachable', 'no (check the network / DNS)');
    }
    if (discordToken && discordToken.split('.').length === 3) {
      try {
        const r = await get(`${DISCORD_API}/users/@me`, { Authorization: `Bot ${discordToken}` });
        if (r.ok) {
          const me = await r.json();
          add('ok', 'Discord token', `accepted, logs in as "${me.username}"`);
        } else add('fail', 'Discord token', r.status === 401 ? 'refused (401): reset it in the Developer Portal and update .env' : `HTTP ${r.status}`);
      } catch {
        add('fail', 'Discord token', 'could not be checked (network)');
      }
    }
    if (cocToken && cocToken.split('.').length === 3) {
      const { createClient } = require('./coc');
      const coc = createClient({ token: cocToken, fetchImpl, maxRetries: 1 });
      try {
        await coc.ping();
        add('ok', 'Clash API key', 'accepted from this machine\'s IP');
      } catch (e) {
        if (e.status === 403 && /invalidIp/i.test(e.reason)) add('fail', 'Clash API key', 'refused: this machine\'s public IP is not on the key. Make a new key for this IP at developer.clashofclans.com');
        else if (e.status === 403) add('fail', 'Clash API key', 'refused (403): the key is wrong or was deleted');
        else if (e.status === 503) add('warn', 'Clash API key', 'cannot be checked: the game is in maintenance. Run preflight again later');
        else add('fail', 'Clash API key', e.status === -1 ? 'Clash API not reachable (network)' : `HTTP ${e.status}`);
      }
    }
  }

  const failed = results.filter((r) => r.level === 'fail').length;
  const warned = results.filter((r) => r.level === 'warn').length;
  out(failed ? `\nNOT READY: ${failed} problem(s) to fix${warned ? `, ${warned} warning(s)` : ''}.` : `\nREADY${warned ? ` (${warned} warning(s))` : ''}. Start with: npm start`);
  return { ok: failed === 0, failed, warned, results };
}

if (require.main === module) {
  runPreflight({ offline: process.argv.includes('--offline') }).then((r) => process.exit(r.ok ? 0 : 1), (e) => {
    console.error(`Preflight crashed: ${e.message}`);
    process.exit(2);
  });
}

module.exports = { runPreflight };
