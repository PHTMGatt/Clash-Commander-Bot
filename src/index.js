// Clash Commander: competitive Clash of Clans player companion + home-clan war alerts + channel tools.
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events } = require('discord.js');
const { load } = require('./config');
const { createClient } = require('./coc');
const { createWarPoller } = require('./poller');
const { loadFired, saveFired } = require('./fired');
const commands = require('./commands');
const { createLinks } = require('./links');
const { createReminders } = require('./reminders');
const { writeHeartbeat } = require('./health');

function main() {
  const config = load();
  if (!config.discordToken) {
    console.error('DISCORD_TOKEN is not set. Put it in .env or the process environment.');
    process.exit(1);
  }
  if (!config.cocToken) console.warn('COC_TOKEN missing: all Clash features are disabled.');
  else if (!config.clanTag) console.warn('CLAN_TAG not set: home-clan /war and channel alerts are off; the player companion still works.');

  fs.mkdirSync(config.dataDir, { recursive: true });
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const coc = createClient({ token: config.cocToken, clanTag: config.clanTag });
  const state = { alertsEnabled: true };
  const links = createLinks(path.join(config.dataDir, 'links.json'));

  const sendTo = async (channelId, payload) => (await client.channels.fetch(channelId)).send(payload);

  const saveSnapshot = (war) => fs.writeFileSync(commands.snapshotFile(config), JSON.stringify(war, null, 2), 'utf8');
  const firedFile = path.join(config.dataDir, 'alerts_sent.json');
  const pollWar = createWarPoller({
    config, coc, state, sendTo, saveSnapshot,
    fired: loadFired(firedFile),
    saveFired: (fired) => saveFired(firedFile, fired),
  });

  client.once(Events.ClientReady, async () => {
    console.log(`Clash Commander online as ${client.user.tag}`);
    try {
      if (config.guildId) await (await client.guilds.fetch(config.guildId)).commands.set(commands.definitions);
      else await client.application.commands.set(commands.definitions);
      console.log('Slash commands registered');
    } catch (err) {
      console.error('Could not register slash commands:', err.message);
    }
    const remindFired = loadFired(path.join(config.dataDir, 'reminders_sent.json'));
    const remind = createReminders({
      coc, links, fired: remindFired,
      saveFired: (f) => saveFired(path.join(config.dataDir, 'reminders_sent.json'), f),
      sendDM: async (userId, content) => (await client.users.fetch(userId)).send({ content, allowedMentions: { parse: [] } }),
    });
    const tick = async () => {
      await pollWar();
      if (config.cocToken) await remind().catch((e) => console.warn('Reminders failed:', e.message));
      writeHeartbeat(config.dataDir); // read by `npm run health` (systemd/Docker health check)
    };
    tick();
    setInterval(tick, config.pollSeconds * 1000);
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    // handle() catches its own errors; this is the last guard so one bad interaction can never
    // become an unhandled rejection that takes the whole bot down.
    commands.handle(interaction, { config, coc, state, sendTo, links }).catch((err) => console.error('Interaction failed:', err));
  });

  client.login(config.discordToken);
}

if (require.main === module) main();
