// Blueprint for Bryen's Clash of Clans Discord ("#1 Clan"), in discord-builder's blueprint format.
// PLAN ONLY: nothing here talks to Discord. It is additive: it adds rooms and plain roles and never
// renames, moves, re-permissions or removes anything that already exists. Leadership roles are not
// in it at all, so a plan can never touch them.
//
// To make it runnable by discord-builder later, its owner adds one line to src/blueprint/index.js:
//   import { buildClash } from '<this file>';  BUILDERS.clash = buildClash;   (same (picks, opts) signature)
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

export const CLAN_GUILD_ID = '1179146733763186688';
export const OWNER_USER_ID = '545066022655229955';
export const COMMANDER_BOT_ID = '1373178255120666674'; // Clash Commander application (MERGE.md)
export const BUILDER_DIR = process.env.DISCORD_BUILDER_DIR || 'D:/Code/_tools/discord-builder';
export const builder = (rel) => import(pathToFileURL(resolve(BUILDER_DIR, rel)).href);

export const TOWN_HALLS = [10, 11, 12, 13, 14, 15, 16, 17];
export const ROLE = { linked: 'Linked', member: 'Clan Member', visitor: 'Visitor', guest: 'Test Guest', th: (n) => `TH${n}` };
// Original palette (no game assets): ember gold, dark iron, elixir violet, war red, capital teal.
export const CLASH_STYLE = { colours: { accent: { hex: '#E8A33D' }, iron: { hex: '#2B2F36' }, league: { hex: '#8B5CF6' }, war: { hex: '#D64545' }, capital: { hex: '#2FA39A' }, ok: { hex: '#23A55A' } } };

/**
 * opts.botUserId: the Clash Commander bot's user id (its application id). Its access to the new rooms is
 * tied to that account, not to a role name someone could reuse.
 * Existing roles are never referenced: leaders with Administrator already see every room, and everyone
 * else in the clan (leaders included) gets Clan Member by linking their account like any member.
 */
// What the blueprint should adapt to in a server state: an existing war status channel, and which bot
// account is actually in the server (found by the managed role Discord gives every bot with permissions).
export function fitTo(state, { botUserId = COMMANDER_BOT_ID } = {}) {
  const reuseWarStatus = (state.channels || []).some((c) => c.type === 0 && /war-status$/i.test(c.name));
  const bots = (state.roles || []).filter((r) => r.managed && r.tags?.bot_id).map((r) => ({ id: r.tags.bot_id, name: r.name, position: r.position }));
  const present = bots.find((b) => b.id === botUserId) || null;
  return { reuseWarStatus, botUserId, botInServer: Boolean(present), botRolePosition: present?.position ?? null, bots };
}

export function buildClash(_picks = {}, { guildId = CLAN_GUILD_ID, ownerId = OWNER_USER_ID, botUserId = COMMANDER_BOT_ID, reuseWarStatus = false } = {}) {
  // reuseWarStatus: the server already has a war status channel (the real one does, in "War Control").
  // Then no second one is created; the bot keeps posting where the clan already looks.
  // Same shapes as discord-builder's text()/voice()/hex() helpers, inlined so this file has no imports to resolve.
  const text = (name, topic, overwrites) => ({ name, type: 0, topic, ...(overwrites ? { overwrites } : {}) });
  const voice = (name, overwrites) => ({ name, type: 2, ...(overwrites ? { overwrites } : {}) });
  const hex = (h) => parseInt(h.replace('#', ''), 16);
  const bot = { target: `member:${botUserId}`, allow: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'EMBED_LINKS', 'ATTACH_FILES', 'READ_MESSAGE_HISTORY'] };
  const board = [{ target: '@everyone', deny: ['SEND_MESSAGES', 'CREATE_PUBLIC_THREADS'] }, bot]; // read-only board the bot keeps
  const talk = [bot];
  const clanOnly = [
    { target: '@everyone', deny: ['VIEW_CHANNEL'] },
    { target: `role:${ROLE.member}`, allow: ['VIEW_CHANNEL'] },
    { target: `member:${botUserId}`, allow: ['VIEW_CHANNEL'] },
  ];
  const plain = { color: 0, hoist: false, mentionable: false, permissions: '0' };

  const categories = [
    { name: 'Command Center', channels: [
      text('start-here', 'Welcome to the clan. Link your Clash account here to get your Town Hall and clan roles. Data marked auto comes from the Clash API.', board),
      text('commander', 'Talk to Clash Commander: /me, /player, /progress, /donations, /games. Replies are private to you.', talk),
    ] },
    { name: 'War Room', overwrites: clanOnly, channels: [
      ...(reuseWarStatus ? [] : [text('war-status', 'Live war board: score, time left, who still has attacks, who missed. Kept by the bot (auto, Clash API).', board)]),
      text('war-calls', 'Call your target with /call base:N and see the board with /calls. Calls are manual input; base results are auto.', talk),
      voice('War Table'),
    ] },
    { name: 'Clan War League', overwrites: clanOnly, channels: [
      text('cwl-standings', 'League table and today\'s matchups. Kept by the bot (auto, Clash API).', board),
      text('cwl-talk', 'Lineups, plans and results. Your own league: /cwl. Clan table: /league.', talk),
    ] },
    { name: 'Clan Capital', overwrites: clanOnly, channels: [
      text('raid-weekend', 'Raid weekend loot, attacks used and who has attacks left. Kept by the bot (auto, Clash API).', board),
      text('capital-talk', 'Raid plans and district upgrades. Your raid weekend: /raids.', talk),
    ] },
  ];
  const gated = categories.slice(1).flatMap((c) => c.channels.map((ch) => ch.name));

  return {
    server: 'clash',
    review: 'clash-server-2026-12-05',
    picks: {},
    guildId,
    // guild.name is left out on purpose: the server is never renamed.
    guild: {},
    roles: [
      { name: ROLE.member, color: hex(CLASH_STYLE.colours.accent.hex), hoist: false, mentionable: false, permissions: '0' },
      { name: ROLE.visitor, ...plain },
      { name: ROLE.linked, ...plain },
      ...TOWN_HALLS.map((n) => ({ name: ROLE.th(n), ...plain })),
      // No member ever gets this one: it exists so the access check can prove what a guest sees.
      { name: ROLE.guest, ...plain },
    ],
    categories,
    memberRoles: [],
    features: {
      style: CLASH_STYLE,
      ownerId,
      guestTestRole: ROLE.guest,
      publicChannels: ['start-here', 'commander'],
      privateCategories: [],
      botUserId,
      // The ONLY roles the bot may ever hand out or take back. Leadership roles are never on this list.
      onboarding: {
        interests: [ROLE.visitor, ROLE.linked, ...TOWN_HALLS.map(ROLE.th)].map((role) => ({ role })),
        games: [{ id: 'clan', label: 'Clan rooms', role: ROLE.member }],
        allowlist: [ROLE.member, ROLE.visitor, ROLE.linked, ...TOWN_HALLS.map(ROLE.th)],
      },
      games: [{ id: 'clan', name: 'Clan rooms', role: ROLE.member, verifiedRole: null, channels: gated }],
    },
  };
}
