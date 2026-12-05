// Clash Commander: competitive Clash of Clans player companion + home-clan war alerts + channel tools.
// Tokens come from the environment only (see deploy/env.example). Nothing here prints them.
const { Client, GatewayIntentBits, Events } = require('discord.js');
const { load } = require('./config');
const { createClient } = require('./coc');
const { createApp } = require('./app');
const { appOwnerIds } = require('./owner');
const { installLogRedaction } = require('./redact');
const { acquireLock } = require('./lock');

function main() {
  let config;
  try {
    config = load();
  } catch (e) {
    console.error(`Configuration error: ${e.message}`);
    process.exit(78); // EX_CONFIG: systemd will not restart-loop on this (see the unit file)
  }
  installLogRedaction([config.discordToken, config.cocToken]);
  if (!config.discordToken) {
    console.error('DISCORD_TOKEN is not set. Put it in .env or the process environment, then run `npm run preflight`.');
    process.exit(78);
  }
  if (!config.cocToken) console.warn('COC_TOKEN missing: all Clash features are disabled.');
  else if (!config.clanTag) console.warn('CLAN_TAG not set: home-clan /war and channel alerts are off; the player companion still works.');

  // One copy per data folder: a second one would double every alert and reminder.
  const lock = acquireLock(config.dataDir);
  if (!lock.ok) {
    console.error(`Another Clash Commander is already running on this data folder (process ${lock.pid ?? 'unknown'}). Stop it first; this copy will not start.`);
    process.exit(78);
  }
  process.on('exit', () => lock.release());

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const coc = createClient({ token: config.cocToken, clanTag: config.clanTag });
  const app = createApp({
    config, coc,
    sendTo: async (channelId, payload) => (await client.channels.fetch(channelId)).send(payload),
    editMessage: async (channelId, messageId, payload) => (await client.channels.fetch(channelId)).messages.edit(messageId, payload),
    sendDM: async (userId, content) => (await client.users.fetch(userId)).send({ content, allowedMentions: { parse: [] } }),
  });

  let timer = null;
  client.once(Events.ClientReady, async () => {
    console.log(`Clash Commander online as ${client.user.tag}`);
    try {
      if (config.guildId) await (await client.guilds.fetch(config.guildId)).commands.set(app.definitions);
      else await client.application.commands.set(app.definitions);
      console.log(`Slash commands registered (${app.definitions.length})`);
    } catch (err) {
      console.error('Could not register slash commands:', err.message);
    }
    if (!config.ownerIds.length) {
      try {
        config.ownerIds = appOwnerIds(await client.application.fetch());
      } catch (err) {
        console.warn('Could not read the application owner; owner-only commands stay locked. Set OWNER_IDS.', err.message);
      }
    }
    app.tick();
    timer = setInterval(() => app.tick(), config.pollSeconds * 1000);
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isButton() || interaction.isModalSubmit()) return void app.handleComponent(interaction);
    if (!interaction.isChatInputCommand()) return;
    // handle() catches its own errors; this is the last guard so one bad interaction can never
    // become an unhandled rejection that takes the whole bot down.
    app.handle(interaction).catch((err) => console.error('Interaction failed:', err));
  });
  client.on(Events.Error, (err) => console.error('Discord client error:', err.message));
  client.on(Events.ShardDisconnect, (ev) => console.warn(`Discord disconnected (code ${ev?.code}); discord.js will reconnect.`));

  // Graceful shutdown: systemd sends SIGTERM on stop/restart/reboot; Ctrl+C sends SIGINT.
  let closing = false;
  async function shutdown(signal, code = 0) {
    if (closing) return;
    closing = true;
    console.log(`${signal}: shutting down`);
    const hard = setTimeout(() => process.exit(code || 1), 12000);
    hard.unref();
    clearInterval(timer);
    try { await app.stop(); } catch { /* keep going */ }
    try { await client.destroy(); } catch { /* keep going */ }
    process.exit(code);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // A stray rejection is logged, not fatal. A real exception leaves the process in an unknown
  // state: log, exit 1, and let systemd/Docker restart it cleanly.
  process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason));
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err);
    shutdown('uncaughtException', 1);
  });

  client.login(config.discordToken).catch((err) => {
    // TokenInvalid / disallowed intents are configuration problems: do not restart-loop on them.
    const bad = err?.code === 'TokenInvalid' || err?.code === 'DisallowedIntents';
    console.error(bad ? 'Discord refused the bot token. Reset it in the Developer Portal and update DISCORD_TOKEN.' : `Discord login failed: ${err?.message}`);
    process.exit(bad ? 78 : 1);
  });
}

if (require.main === module) main();
