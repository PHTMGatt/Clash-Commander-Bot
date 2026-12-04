// Clash Commander: one command set. Home-clan war tools and channel safety tools, plus the
// clan-agnostic player companion (./companion.js).
const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, PermissionFlagsBits, PermissionsBitField, MessageFlags } = require('discord.js');
const { warStatusEmbed, warStatsEmbed } = require('./war');
const companion = require('./companion');

const startedAt = Date.now();

const definitions = [
  new SlashCommandBuilder().setName('ping').setDescription('Check that the bot is online'),
  new SlashCommandBuilder().setName('status').setDescription('Bot health: uptime, war polling and alerts'),
  new SlashCommandBuilder()
    .setName('war')
    .setDescription('Home clan war tools (needs CLAN_TAG)')
    .addSubcommand((s) => s.setName('status').setDescription('Post current war status'))
    .addSubcommand((s) =>
      s
        .setName('alerts')
        .setDescription('Turn war alerts on or off')
        .addStringOption((o) =>
          o.setName('mode').setDescription('on or off').setRequired(true).addChoices({ name: 'on', value: 'on' }, { name: 'off', value: 'off' })
        )
    )
    .addSubcommand((s) => s.setName('stats').setDescription('Post the last saved war snapshot')),
  new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Lock this channel (no sending messages for @everyone)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Unlock this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setDMPermission(false),
  new SlashCommandBuilder()
    .setName('cleanup')
    .setDescription('Delete recent bot messages in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setDMPermission(false)
    .addIntegerOption((o) => o.setName('count').setDescription('How many (default 20)').setMinValue(1).setMaxValue(50)),
  new SlashCommandBuilder()
    .setName('whoami')
    .setDescription('Show the bot identity and permissions in this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setDMPermission(false),
].map((c) => c.toJSON()).concat(companion.definitions);

// Discord already hides these from members without the permission; this is the server-side check.
function requires(interaction, flag) {
  return interaction.memberPermissions?.has(flag) ?? false;
}

const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
};

const duration = (ms) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};

// /status (from Clash Commander), extended with what matters for War Oracle. Pure, for tests.
// Never includes tokens or the clan tag.
function statusEmbed({ config, state, now = Date.now(), started = startedAt, nodeVersion = process.version }) {
  const warReady = Boolean(config.cocToken && config.clanTag);
  const lp = state.lastPoll;
  let poll = 'Not polled yet';
  if (!warReady) poll = 'Off (COC_TOKEN or CLAN_TAG missing)';
  else if (lp) poll = lp.ok ? `OK ${ago(now - lp.at)} (${lp.warState})` : `Failed ${ago(now - lp.at)}: ${lp.error}`;
  return {
    title: '🛠 Clash Commander status',
    color: lp && !lp.ok ? 0xe5534b : 0x2ea043,
    fields: [
      { name: 'Status', value: '🟢 Online', inline: true },
      { name: 'Uptime', value: duration(now - started), inline: true },
      { name: 'Node', value: nodeVersion, inline: true },
      { name: 'War polling', value: poll, inline: false },
      { name: 'Alerts', value: `${state.alertsEnabled ? 'On' : 'Off'}${config.alertsChannelId ? '' : ' (no alerts channel set)'}`, inline: true },
      { name: 'Poll every', value: `${config.pollSeconds}s`, inline: true },
    ],
  };
}

function snapshotFile(config) {
  return path.join(config.dataDir, 'war_snapshot.json');
}

// ctx: { config, coc, state: { alertsEnabled }, sendTo(channelId, payload) }
async function handle(interaction, ctx) {
  const { config } = ctx;
  const eph = { flags: MessageFlags.Ephemeral };

  // Every reply is awaited inside this try. A returned-but-unawaited promise skips the catch, so
  // Discord rejecting a reply (e.g. 10062 Unknown interaction) became an unhandled rejection that
  // crashed the bot.
  try {
    if (config.commandsChannelId && interaction.channelId !== config.commandsChannelId) {
      return await interaction.reply({ content: `Use commands in <#${config.commandsChannelId}>.`, ...eph });
    }

    if (await companion.handleCompanion(interaction, ctx)) return;

    switch (interaction.commandName) {
      case 'ping': {
        const s = Math.floor((Date.now() - startedAt) / 1000);
        return await interaction.reply({ content: `🧙‍♂️ Online. Uptime ${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m.`, ...eph });
      }

      case 'status':
        return await interaction.reply({ embeds: [statusEmbed({ config, state: ctx.state })], ...eph });

      case 'war': {
        await interaction.deferReply(eph);
        const sub = interaction.options.getSubcommand();

        if (sub === 'alerts') {
          const mode = interaction.options.getString('mode', true);
          ctx.state.alertsEnabled = mode === 'on';
          return await interaction.editReply(`✅ War alerts are **${mode.toUpperCase()}** (until the bot restarts).`);
        }

        if (sub === 'stats') {
          const file = snapshotFile(config);
          if (!fs.existsSync(file)) return await interaction.editReply('⚠️ No snapshot saved yet. Run `/war status` once or wait a few minutes.');
          const target = config.statsChannelId || interaction.channelId;
          await ctx.sendTo(target, { embeds: [warStatsEmbed(JSON.parse(fs.readFileSync(file, 'utf8')))] });
          return await interaction.editReply(`✅ Posted in <#${target}>.`);
        }

        // status
        const target = config.statusChannelId || interaction.channelId;
        let war;
        try {
          war = await ctx.coc.currentWar();
          await ctx.sendTo(target, { embeds: [warStatusEmbed(war)] });
        } catch (e) {
          if (e.status === 404) return await interaction.editReply('⚠️ No active war right now.');
          if (e.status === 403) return await interaction.editReply('❌ Clash API refused the key (check the key and its allowed IP).');
          return await interaction.editReply(`❌ ${e.message}`);
        }
        return await interaction.editReply(`✅ Posted in <#${target}>${war.state === 'notInWar' ? ' (no active war)' : ''}.`);
      }

      case 'lockdown':
      case 'unlock': {
        if (!requires(interaction, PermissionFlagsBits.ManageChannels)) return await interaction.reply({ content: 'You need Manage Channels.', ...eph });
        const lock = interaction.commandName === 'lockdown';
        await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: lock ? false : null });
        return await interaction.reply({ content: lock ? '🔒 Channel locked.' : '🔓 Channel unlocked.', ...eph });
      }

      case 'cleanup': {
        if (!requires(interaction, PermissionFlagsBits.ManageMessages)) return await interaction.reply({ content: 'You need Manage Messages.', ...eph });
        const count = interaction.options.getInteger('count') ?? 20;
        const messages = await interaction.channel.messages.fetch({ limit: 100 });
        const mine = messages.filter((m) => m.author.id === interaction.client.user.id).first(count);
        const deleted = mine.length ? await interaction.channel.bulkDelete(mine, true) : { size: 0 };
        return await interaction.reply({ content: `🧹 Deleted ${deleted.size} of my messages.`, ...eph });
      }

      case 'whoami': {
        if (!requires(interaction, PermissionFlagsBits.ManageGuild)) return await interaction.reply({ content: 'You need Manage Server.', ...eph });
        const me = interaction.guild.members.me;
        const perms = new PermissionsBitField(me.permissions).toArray().join(', ');
        return await interaction.reply({
          embeds: [
            {
              title: '🤖 Bot identity',
              fields: [
                { name: 'Server', value: interaction.guild.name, inline: true },
                { name: 'Bot', value: me.user.tag, inline: true },
                { name: 'Roles', value: me.roles.cache.map((r) => r.name).join(', ').slice(0, 900) || 'None' },
                { name: 'Permissions', value: perms.slice(0, 900) || 'None' },
              ],
            },
          ],
          ...eph,
        });
      }

      default:
        return await interaction.reply({ content: 'Unknown command.', ...eph });
    }
  } catch (err) {
    console.error(`/${interaction.commandName} failed:`, err);
    const msg = 'Something went wrong running that command.';
    if (interaction.deferred || interaction.replied) return interaction.editReply(msg).catch(() => {});
    return interaction.reply({ content: msg, ...eph }).catch(() => {});
  }
}

module.exports = { definitions, handle, snapshotFile, statusEmbed };
