// Clash Commander: one command set. Home-clan war tools and channel safety tools, plus the
// clan-agnostic player companion (./companion.js).
const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, PermissionFlagsBits, PermissionsBitField, MessageFlags } = require('discord.js');
const { warStatusEmbed, warStatsEmbed } = require('./war');
const companion = require('./companion');
const { friendlyError } = require('./errors');
const { isOwner } = require('./owner');
const { brand, COLOR } = require('./style');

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
    .setDescription('Bot owner only: delete recent bot messages in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setDMPermission(false)
    .addIntegerOption((o) => o.setName('count').setDescription('How many (default 20)').setMinValue(1).setMaxValue(50))
    .addBooleanOption((o) => o.setName('confirm').setDescription('Really delete (cannot be undone). Without it you get a preview.')),
  new SlashCommandBuilder()
    .setName('panel')
    .setDescription('Bot owner only: post a standing board in this channel (kept up to date by the bot)')
    .setDefaultMemberPermissions(0n)
    .setDMPermission(false)
    .addStringOption((o) => o.setName('kind').setDescription('Which board').setRequired(true)
      .addChoices({ name: 'welcome (link button)', value: 'welcome' }, { name: 'war room', value: 'warroom' }, { name: 'league', value: 'league' }, { name: 'clan capital', value: 'capital' })),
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

// Server moderators with the permission, or the bot owner.
function allowed(interaction, ctx, flag) {
  return requires(interaction, flag) || isOwner(ctx.config, interaction.user?.id);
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

// /status: bot health at a glance. Pure, for tests.
// Never includes tokens or the clan tag.
function statusEmbed({ config, state, now = Date.now(), started = startedAt, nodeVersion = process.version, api = null, linked = null }) {
  const warReady = Boolean(config.cocToken && config.clanTag);
  const lp = state.lastPoll;
  let poll = 'Not polled yet';
  if (!warReady) poll = 'Off (COC_TOKEN or CLAN_TAG missing)';
  else if (lp) poll = lp.ok ? `OK ${ago(now - lp.at)} (${lp.warState})` : `Failed ${ago(now - lp.at)}: ${lp.error}`;
  let apiLine = null;
  if (api) {
    if (!config.cocToken) apiLine = 'Off (COC_TOKEN missing)';
    else if (api.maintenance) apiLine = '🟠 Game maintenance';
    else if (api.lastError && api.lastError.at > api.lastOkAt) apiLine = `🔴 Last call failed ${ago(now - api.lastError.at)} (${api.lastError.status === -1 ? 'network' : `HTTP ${api.lastError.status}`})`;
    else if (api.lastOkAt) apiLine = `🟢 OK ${ago(now - api.lastOkAt)} · ${api.calls} calls, ${api.retries} retries`;
    else apiLine = 'No calls yet';
  }
  const extra = [];
  if (apiLine) extra.push({ name: 'Clash API', value: apiLine, inline: false });
  if (linked !== null) extra.push({ name: 'Linked accounts', value: String(linked), inline: true });
  return brand({
    title: '🛠 Clash Commander status',
    fields: [
      { name: 'Status', value: '🟢 Online', inline: true },
      { name: 'Uptime', value: duration(now - started), inline: true },
      { name: 'Node', value: nodeVersion, inline: true },
      { name: 'War polling', value: poll, inline: false },
      { name: 'Alerts', value: `${state.alertsEnabled ? 'On' : 'Off'}${config.alertsChannelId ? '' : ' (no alerts channel set)'}`, inline: true },
      { name: 'Poll every', value: `${config.pollSeconds}s`, inline: true },
      ...extra,
    ],
  }, 'Status', { color: (lp && !lp.ok) || api?.maintenance ? COLOR.war : COLOR.ok, source: 'bot' });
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
        return await interaction.reply({
          embeds: [statusEmbed({ config, state: ctx.state, api: ctx.coc.health?.() ?? null, linked: ctx.links?.allAccounts?.().length ?? null })],
          ...eph,
        });

      case 'war': {
        await interaction.deferReply(eph);
        const sub = interaction.options.getSubcommand();

        if (sub === 'alerts') {
          // A bot admin setting: the bot owner only, checked here on the server side.
          if (!isOwner(config, interaction.user?.id)) return await interaction.editReply('Only the bot owner can change war alerts. Nothing was changed.');
          const mode = interaction.options.getString('mode', true);
          ctx.state.alertsEnabled = mode === 'on';
          let kept = ' It is saved and survives restarts.';
          try { ctx.saveSettings?.({ alertsEnabled: ctx.state.alertsEnabled }); } catch { kept = ' (Could not save it: it lasts until the bot restarts.)'; }
          if (!ctx.saveSettings) kept = '';
          return await interaction.editReply(`✅ War alerts are **${mode.toUpperCase()}**.${kept}`);
        }

        if (sub === 'stats') {
          const file = snapshotFile(config);
          if (!fs.existsSync(file)) return await interaction.editReply('⚠️ No snapshot saved yet. Run `/war status` once or wait a few minutes.');
          const target = config.statsChannelId || interaction.channelId;
          await ctx.sendTo(target, { embeds: [warStatsEmbed(JSON.parse(fs.readFileSync(file, 'utf8')))], allowedMentions: { parse: [] } });
          return await interaction.editReply(`✅ Posted in <#${target}>.`);
        }

        // status
        const target = config.statusChannelId || interaction.channelId;
        let war;
        try {
          war = await ctx.coc.currentWar();
          await ctx.sendTo(target, { embeds: [warStatusEmbed(war)], allowedMentions: { parse: [] } });
        } catch (e) {
          if (e.status === 404) return await interaction.editReply('⚠️ No active war right now.');
          if (e.status === undefined) throw e; // Discord could not post: handled by the outer catch
          return await interaction.editReply(`❌ ${friendlyError(e)}`);
        }
        return await interaction.editReply(`✅ Posted in <#${target}>${war.state === 'notInWar' ? ' (no active war)' : ''}.`);
      }

      case 'lockdown':
      case 'unlock': {
        if (!allowed(interaction, ctx, PermissionFlagsBits.ManageChannels)) return await interaction.reply({ content: 'You need Manage Channels.', ...eph });
        const lock = interaction.commandName === 'lockdown';
        await interaction.channel.permissionOverwrites.edit(interaction.guild.roles.everyone, { SendMessages: lock ? false : null });
        return await interaction.reply({ content: lock ? '🔒 Channel locked.' : '🔓 Channel unlocked.', ...eph });
      }

      case 'cleanup': {
        // Deleting messages cannot be undone: bot owner only, and only with confirm:true.
        if (!isOwner(config, interaction.user?.id)) return await interaction.reply({ content: 'Only the bot owner can delete messages with this command. Nothing was deleted.', ...eph });
        const count = interaction.options.getInteger('count') ?? 20;
        const messages = await interaction.channel.messages.fetch({ limit: 100 });
        const mine = messages.filter((m) => m.author.id === interaction.client.user.id).first(count);
        if (!interaction.options.getBoolean?.('confirm')) {
          return await interaction.reply({ content: `Preview: this would delete ${mine.length} of my messages here, permanently. Run it again with \`confirm:True\` to do it.`, ...eph });
        }
        const deleted = mine.length ? await interaction.channel.bulkDelete(mine, true) : { size: 0 };
        return await interaction.reply({ content: `🧹 Deleted ${deleted.size} of my messages.`, ...eph });
      }

      case 'panel': {
        // Bot admin command: the bot owner only, whatever Discord permissions the caller has.
        if (!isOwner(config, interaction.user?.id)) return await interaction.reply({ content: 'Only the bot owner can post boards. Nothing was posted.', ...eph });
        if (!ctx.boards) return await interaction.reply({ content: 'Boards are not running on this bot.', ...eph });
        await interaction.deferReply(eph);
        const kind = interaction.options.getString('kind', true);
        try {
          await ctx.boards.post(kind, interaction.channelId);
        } catch (e) {
          return await interaction.editReply(`❌ ${friendlyError(e)}`);
        }
        return await interaction.editReply(kind === 'welcome' ? '✅ Welcome card posted here.' : `✅ ${kind} board posted here. I keep it up to date; I never delete it.`);
      }

      case 'whoami': {
        if (!allowed(interaction, ctx, PermissionFlagsBits.ManageGuild)) return await interaction.reply({ content: 'You need Manage Server.', ...eph });
        const me = interaction.guild.members.me;
        const perms = new PermissionsBitField(me.permissions).toArray().join(', ');
        return await interaction.reply({
          embeds: [
            brand({
              title: '🤖 Bot identity',
              fields: [
                { name: 'Server', value: interaction.guild.name, inline: true },
                { name: 'Bot', value: me.user.tag, inline: true },
                { name: 'Roles', value: me.roles.cache.map((r) => r.name).join(', ').slice(0, 900) || 'None' },
                { name: 'Permissions', value: perms.slice(0, 900) || 'None' },
              ],
            }, 'Server', { color: COLOR.iron, source: 'bot' }),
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

module.exports = { definitions, handle, snapshotFile, statusEmbed, allowed };
