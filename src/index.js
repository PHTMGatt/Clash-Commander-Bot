// War Oracle: Clash of Clans war intelligence + channel safety tools in one Discord bot.
const fs = require('fs');
const path = require('path');
const { Client, GatewayIntentBits, Events } = require('discord.js');
const { load } = require('./config');
const { createClient } = require('./coc');
const { createWarPoller } = require('./poller');
const { loadFired, saveFired } = require('./fired');
const commands = require('./commands');

function main() {
  const config = load();
  if (!config.discordToken) {
    console.error('DISCORD_TOKEN is not set. Put it in .env or the process environment.');
    process.exit(1);
  }
  if (!config.cocToken || !config.clanTag) console.warn('COC_TOKEN or CLAN_TAG missing: war commands and alerts are disabled.');

  fs.mkdirSync(config.dataDir, { recursive: true });
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const coc = createClient({ token: config.cocToken, clanTag: config.clanTag });
  const state = { alertsEnabled: true };

  const sendTo = async (channelId, payload) => (await client.channels.fetch(channelId)).send(payload);

  const saveSnapshot = (war) => fs.writeFileSync(commands.snapshotFile(config), JSON.stringify(war, null, 2), 'utf8');
  const firedFile = path.join(config.dataDir, 'alerts_sent.json');
  const pollWar = createWarPoller({
    config, coc, state, sendTo, saveSnapshot,
    fired: loadFired(firedFile),
    saveFired: (fired) => saveFired(firedFile, fired),
  });

  client.once(Events.ClientReady, async () => {
    console.log(`War Oracle online as ${client.user.tag}`);
    try {
      if (config.guildId) await (await client.guilds.fetch(config.guildId)).commands.set(commands.definitions);
      else await client.application.commands.set(commands.definitions);
      console.log('Slash commands registered');
    } catch (err) {
      console.error('Could not register slash commands:', err.message);
    }
    pollWar();
    setInterval(pollWar, config.pollSeconds * 1000);
  });

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    // handle() catches its own errors; this is the last guard so one bad interaction can never
    // become an unhandled rejection that takes the whole bot down.
    commands.handle(interaction, { config, coc, state, sendTo }).catch((err) => console.error('Interaction failed:', err));
  });

  client.login(config.discordToken);
}

if (require.main === module) main();
