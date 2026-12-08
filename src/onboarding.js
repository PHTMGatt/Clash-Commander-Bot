// Onboarding for a clan server: one welcome card with a "Link my account" button.
//   button -> modal (player tag, optional call name, optional in-game API token)
//          -> the tag is checked against the official Clash API (name, Town Hall and clan come from there)
//          -> roles from the allowlist in ./roles.js
// Everything a client sends is treated as untrusted: unknown ids are ignored, the server is checked,
// each member is rate limited, and role names never come from the client.
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, MessageFlags } = require('discord.js');
const { displayTag } = require('./tags');
const { snapshotOf } = require('./player');
const { wantedRoles, syncRoles, ROLE } = require('./roles');
const { friendlyError } = require('./errors');
const { brand, COLOR, auto, manual } = require('./style');

const OB = { begin: 'ob:begin', refresh: 'ob:refresh', modal: 'ob:tag' };
const MAX_APPLIES = 5; // role changes per member ...
const APPLY_WINDOW_MS = 10 * 60_000; // ... per 10 minutes

function welcomeCard({ clanName = 'the clan' } = {}) {
  const embed = brand(new EmbedBuilder()
    .setTitle('Welcome, Chief')
    .setDescription(`This is the command center for **${clanName}**.\nLink your Clash of Clans account once and the rooms that fit you open.`)
    .addFields(
      { name: 'What you type', value: 'Your player tag (in game: profile, under your name). A call name if you want one.', inline: false },
      { name: 'What the game tells us', value: 'Your name, Town Hall and clan. Nobody types those, so nobody can fake them.', inline: false },
      { name: 'Clan rooms', value: 'War Room, League and Capital open for clan members who prove the account is theirs with the in-game API token (Settings > More Settings).', inline: false },
    ), 'Start here', { color: COLOR.gold, source: 'mixed' });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(OB.begin).setLabel('Link my account').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(OB.refresh).setLabel('Refresh my roles').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

function tagModal() {
  const input = (id, label, o = {}) => new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(Boolean(o.required)).setMaxLength(o.max ?? 32).setPlaceholder(o.hint ?? ''));
  return new ModalBuilder().setCustomId(OB.modal).setTitle('Link your Clash account').addComponents(
    input('tag', 'Player tag', { required: true, max: 16, hint: '#2PP0JC8' }),
    input('name', 'Call name (optional)', { max: 32, hint: 'What should we call you?' }),
    input('api_token', 'In-game API token (optional)', { max: 32, hint: 'Proves it is you: Settings > More Settings' }),
  );
}

function createOnboarding({ coc, links, config, now = () => Date.now(), log = console }) {
  const applies = new Map(); // userId -> [timestamps]
  const eph = { flags: MessageFlags.Ephemeral };

  function limited(uid) {
    const t = now();
    const recent = (applies.get(uid) || []).filter((x) => t - x < APPLY_WINDOW_MS);
    if (recent.length >= MAX_APPLIES) { applies.set(uid, recent); return true; }
    recent.push(t);
    applies.set(uid, recent);
    return false;
  }

  // Links (when new) and syncs roles for one account; returns the summary card.
  async function apply(interaction, { tag, callName = null, apiToken = null }) {
    const uid = interaction.user.id;
    const t = displayTag(tag);
    const other = links.ownerOf(t);
    // Someone else holds this tag: only the in-game API token (proof of ownership today) can move it.
    if (other && other !== uid && !apiToken) throw Object.assign(new Error(`${t} is already linked to another member here. If it is yours, press **Link my account** again and add your in-game API token to prove it.`), { status: 400 });
    const p = await coc.player(t);
    let verified = Boolean(links.account(uid, t)?.verified);
    if (apiToken) {
      const r = await coc.verifyToken(t, apiToken);
      if (r.status !== 'ok') throw Object.assign(new Error('That API token is not valid for this account. Tokens are single-use: get a fresh one in game and try again.'), { status: 400 });
      verified = true;
    }
    links.link(uid, t, { verified, name: p.name });
    if (!links.account(uid, t).snapshot) links.swapSnapshot(uid, t, snapshotOf(p, now()));
    if (callName !== null) links.setCallName(uid, callName);
    const { want, inHome } = wantedRoles(p, { clanTag: config.clanTag, verified });
    const res = await syncRoles({ guild: interaction.guild, member: interaction.member, want });
    const shown = links.callName(uid);
    const embed = brand(new EmbedBuilder()
      .setTitle(`Linked: ${p.name}`)
      .addFields(
        { name: auto('Player'), value: `${p.name} (${p.tag})`, inline: true },
        { name: auto('Town Hall'), value: String(p.townHallLevel ?? '?'), inline: true },
        { name: auto('Clan'), value: p.clan ? p.clan.name : 'Not in a clan', inline: true },
        { name: manual('Call name'), value: shown || 'not given', inline: true },
        { name: 'Ownership', value: verified ? 'Verified with the in-game API token' : 'Not verified', inline: true },
        { name: 'Your roles', value: want.join(', '), inline: false },
      ), 'Onboarding', { color: verified ? COLOR.ok : COLOR.gold, source: 'mixed' });
    const notes = [];
    if (inHome && !verified) notes.push(`You are in the clan, but the clan rooms need proof the account is yours. Press **Link my account** again and add your in-game API token to get **${ROLE.member}**.`);
    if (res.refused.length) notes.push(`Some roles could not be set (${res.refused.join('; ')}). A leader can sort that out; nothing else was changed.`);
    if (notes.length) embed.setDescription(notes.join('\n'));
    return { embeds: [embed] };
  }

  // Returns true when the interaction was ours (handled or refused).
  async function handle(interaction) {
    const id = String(interaction.customId || '');
    if (!Object.values(OB).includes(id)) return false;
    const isModal = interaction.isModalSubmit?.() === true;
    const isButton = interaction.isButton?.() === true;
    // A modal id must arrive as a modal submit and a button id as a button press; anything else is forged.
    if ((id === OB.modal) !== isModal || (id !== OB.modal && !isButton)) return true;
    try {
      if (!interaction.guild || !interaction.member) return void await interaction.reply({ content: 'Use this inside the clan server.', ...eph }), true;
      if (config.guildId && interaction.guild.id !== config.guildId) return void await interaction.reply({ content: 'Onboarding is not set up for this server.', ...eph }), true;
      const uid = interaction.user.id;

      if (id === OB.begin) { await interaction.showModal(tagModal()); return true; }

      if (limited(uid)) return void await interaction.reply({ content: 'That is a lot of changes in a short time. Try again in a few minutes.', ...eph }), true;
      await interaction.deferReply(eph);
      if (id === OB.refresh) {
        const mine = links.tags(uid);
        if (!mine.length) return void await interaction.editReply('Nothing linked yet. Press **Link my account** first.'), true;
        await interaction.editReply(await apply(interaction, { tag: mine[0] }));
        return true;
      }
      const field = (k) => { try { return String(interaction.fields.getTextInputValue(k) ?? '').trim(); } catch { return ''; } };
      await interaction.editReply(await apply(interaction, { tag: field('tag'), callName: field('name').replace(/[@#`*_~|<>\\]/g, '').slice(0, 32), apiToken: field('api_token') || null }));
    } catch (e) {
      if (e.status === undefined) log.error('Onboarding failed:', e.message);
      const msg = `⚠️ ${friendlyError(e)}`;
      if (interaction.deferred || interaction.replied) await interaction.editReply(msg).catch(() => {});
      else await interaction.reply({ content: msg, ...eph }).catch(() => {});
    }
    return true;
  }

  return { handle, apply };
}

module.exports = { createOnboarding, welcomeCard, tagModal, OB, MAX_APPLIES, APPLY_WINDOW_MS };
