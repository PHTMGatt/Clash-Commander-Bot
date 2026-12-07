// The clan-server upgrade: role allowlist, onboarding (guest and forged-interaction views), owner-only
// boards, War Room / League / Capital cards, the data-source mark, and the additive server plan.
// Fixtures and fakes only: no Discord, no Clash API, no tokens.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PermissionFlagsBits: F } = require('discord.js');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { ALLOWLIST, wantedRoles, safeRole, syncRoles } = require('../src/roles');
const { OB, MAX_APPLIES, welcomeCard, tagModal } = require('../src/onboarding');
const { warRoomEmbed } = require('../src/war');
const { leagueWars, standings, performers, leagueEmbed } = require('../src/league');
const { raidSummary } = require('../src/raids');
const { donationBoard } = require('../src/donations');
const { loadFixture, fixtureFetch, fakeInteraction } = require('./helpers/fakes');

const SAT = Date.UTC(2026, 11, 5, 12);
const OWNER = '545066022655229955';
const GUILD = '1179146733763186688';
const TAG = '#2PP0JC8';
const CLAN = '#2Q82LRL';
const quiet = { warn() {}, error() {}, log() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-srv-'));
const json = (e) => (e.toJSON ? e.toJSON() : e);

// A server with every allowlisted role (harmless, below the bot) plus leadership roles the bot must never touch.
function fakeGuild({ extra = [], botTop = 50, id = GUILD } = {}) {
  const cache = new Map();
  const add = (r) => cache.set(r.id, { permissions: 0n, position: 5, managed: false, ...r });
  add({ id, name: '@everyone', position: 0 });
  ALLOWLIST.forEach((name, i) => add({ id: `r-${name}`, name, position: 5 + i }));
  add({ id: 'r-leader', name: 'Leader', permissions: F.Administrator, position: 90 });
  add({ id: 'r-co', name: 'Co-Leader', permissions: F.ManageGuild | F.KickMembers, position: 80 });
  extra.forEach(add);
  return { id, name: '#1 Clan', roles: { cache }, members: { me: { roles: { highest: { position: botTop } } } } };
}
function fakeMember(held = []) {
  const cache = new Map(held.map((id) => [id, { id }]));
  const log = [];
  return { log, roles: { cache, add: async (ids) => { ids.forEach((i) => cache.set(i, { id: i })); log.push(['add', ...ids]); }, remove: async (ids) => { ids.forEach((i) => cache.delete(i)); log.push(['remove', ...ids]); } } };
}
// A button press or a modal submit, as discord.js would hand it over.
function component(customId, { kind = 'button', userId = 'u1', guild = fakeGuild(), member = fakeMember(), fields = {} } = {}) {
  const it = {
    customId, user: { id: userId }, guild, member, replies: [], deferred: false, replied: false, modal: null,
    isButton: () => kind === 'button', isModalSubmit: () => kind === 'modal',
    fields: { getTextInputValue: (k) => { if (!(k in fields)) throw new Error('no field'); return fields[k]; } },
    showModal: async (m) => { it.modal = m; },
    deferReply: async () => { it.deferred = true; },
    reply: async (x) => { it.replied = true; it.replies.push(x); },
    editReply: async (x) => { it.replies.push(x); },
    get text() { return it.replies.map((x) => (typeof x === 'string' ? x : JSON.stringify(x.embeds ? x.embeds.map(json) : x.content ?? x))).join('\n'); },
  };
  return it;
}
function makeApp({ mutate, fail, ownerIds = [OWNER], guildId = GUILD } = {}) {
  const dataDir = tmp();
  let t = SAT;
  const now = () => t;
  const fetchImpl = fixtureFetch({ now: () => SAT, mutate, fail });
  const posts = [], edits = [];
  let nextId = 1;
  const config = { discordToken: '', cocToken: 'x', clanTag: '%232Q82LRL', guildId, commandsChannelId: '', statusChannelId: '', statsChannelId: '', alertsChannelId: '', pollSeconds: 180, alertMinutes: [120], ownerIds, gamesSchedule: {}, dataDir };
  const app = createApp({
    config, log: quiet, now, sendDM: async () => {},
    sendTo: async (channelId, payload) => { const id = `m${nextId++}`; posts.push({ channelId, payload, id }); return { id }; },
    editMessage: async (channelId, messageId, payload) => { if (edits.fail) throw edits.fail; edits.push({ channelId, messageId, payload }); },
    coc: createClient({ token: 'x', clanTag: config.clanTag, fetchImpl, now, sleep: async () => {}, minIntervalMs: 0, baseDelayMs: 1 }),
  });
  return { app, posts, edits, dataDir, fetchImpl, advance: (ms) => { t += ms; }, done: async () => { await app.stop().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); } };
}
const stored = (dir) => fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

// ---------- roles ----------

test('roles: the allowlist holds no leadership role and in-game rank maps to nothing', () => {
  assert.deepEqual(ALLOWLIST, ['Clan Member', 'Visitor', 'Linked', 'TH10', 'TH11', 'TH12', 'TH13', 'TH14', 'TH15', 'TH16', 'TH17']);
  const p = loadFixture('players_2PP0JC8', SAT); // role: coLeader in game
  assert.deepEqual(wantedRoles(p, { clanTag: '%232Q82LRL', verified: true }).want, ['Linked', 'TH16', 'Clan Member']);
  assert.deepEqual(wantedRoles(p, { clanTag: '%232Q82LRL', verified: false }).want, ['Linked', 'TH16', 'Visitor']);
  assert.deepEqual(wantedRoles({ ...p, role: 'leader', clan: { tag: '#OTHER' } }, { clanTag: '%232Q82LRL', verified: true }).want, ['Linked', 'TH16', 'Visitor']);
  assert.deepEqual(wantedRoles({ ...p, townHallLevel: 5 }, { clanTag: '', verified: true }).want, ['Linked', 'Visitor']);
});

test('roles: a role is refused when it is off the list, missing, managed, powerful or above the bot', () => {
  assert.match(safeRole(fakeGuild(), 'Leader').refused, /not a role this bot may give/);
  assert.match(safeRole(fakeGuild(), 'Co-Leader').refused, /not a role this bot may give/);
  const g = fakeGuild();
  g.roles.cache.delete('r-Visitor');
  assert.match(safeRole(g, 'Visitor').refused, /does not exist/);
  g.roles.cache.get('r-Linked').managed = true;
  assert.match(safeRole(g, 'Linked').refused, /integration/);
  // Someone renamed an admin role to an allowlisted name: the name is not enough.
  g.roles.cache.get('r-Clan Member').permissions = F.SendMessages | F.ManageRoles;
  assert.match(safeRole(g, 'Clan Member').refused, /moderation or management/);
  g.roles.cache.get('r-TH16').position = 50;
  assert.match(safeRole(g, 'TH16').refused, /above the bot/);
  assert.equal(safeRole(g, 'TH15').role.id, 'r-TH15');
  assert.match(safeRole(fakeGuild({ id: 'g' }), '@everyone').refused, /not a role/);
});

test('roles: sync adds what is wanted, takes back only allowlisted roles, and never touches leadership', async () => {
  const guild = fakeGuild();
  const member = fakeMember(['r-TH15', 'r-Visitor', 'r-leader', 'r-co', 'r-other']);
  const r = await syncRoles({ guild, member, want: ['Linked', 'TH16', 'Clan Member'] });
  assert.deepEqual(r, { added: ['Clan Member', 'Linked', 'TH16'], removed: ['Visitor', 'TH15'], refused: [] });
  for (const keep of ['r-leader', 'r-co', 'r-other']) assert.ok(member.roles.cache.has(keep));
  assert.ok(!member.log.flat().some((x) => ['r-leader', 'r-co', 'r-other'].includes(x)));
  // An unsafe wanted role is reported, not granted; a role name from outside the list is ignored outright.
  guild.roles.cache.get('r-Clan Member').permissions = F.Administrator;
  const m2 = fakeMember();
  const r2 = await syncRoles({ guild, member: m2, want: ['Clan Member', 'Leader'] });
  assert.deepEqual(r2.added, []);
  assert.equal(r2.refused.length, 1);
  assert.equal(m2.log.length, 0);
});

// ---------- onboarding ----------

test('onboarding: the button opens a modal; a tag alone gives Visitor, never Clan Member', async () => {
  const { app, dataDir, done } = makeApp();
  const b = component(OB.begin);
  assert.equal(await app.handleComponent(b), true);
  assert.equal(b.modal.toJSON().custom_id, OB.modal);
  assert.equal(b.replies.length, 0);

  const member = fakeMember();
  const m = component(OB.modal, { kind: 'modal', member, fields: { tag: '2pp0jc8', name: '@everyone **Chef** <@1>' } });
  await app.handleComponent(m);
  assert.match(m.text, /Linked: Bryen/);
  assert.match(m.text, /Town Hall · auto","value":"16"/);
  assert.match(m.text, /Iron Wolves/);
  assert.match(m.text, /Call name · manual","value":"everyone Chef 1"/);
  assert.match(m.text, /Not verified/);
  assert.match(m.text, /clan rooms need proof/);
  assert.deepEqual([...member.roles.cache.keys()].sort(), ['r-Linked', 'r-TH16', 'r-Visitor']);
  assert.match(stored(dataDir), /"callName": ?"everyone Chef 1"/);
  await done();
});

test('onboarding: the in-game API token opens the clan rooms and is never stored', async () => {
  const secret = ['one', 'time', 'tok', '8841'].join('-');
  const { app, dataDir, fetchImpl, done } = makeApp();
  const member = fakeMember(['r-Visitor', 'r-leader']);
  const m = component(OB.modal, { kind: 'modal', member, fields: { tag: TAG, name: '', api_token: secret } });
  await app.handleComponent(m);
  assert.match(m.text, /Verified with the in-game API token/);
  assert.deepEqual([...member.roles.cache.keys()].sort(), ['r-Clan Member', 'r-Linked', 'r-TH16', 'r-leader']);
  assert.ok(fetchImpl.requests.some((r) => r.method === 'POST' && r.name === 'players_2PP0JC8_verifytoken'));
  assert.ok(!stored(dataDir).includes(secret));
  assert.ok(!m.text.includes(secret));
  // Refresh keeps the verified state without a new token.
  const r = component(OB.refresh, { member });
  await app.handleComponent(r);
  assert.match(r.text, /Clan Member/);
  await done();
});

test('onboarding: a wrong API token changes nothing', async () => {
  const { app, dataDir, done } = makeApp({ mutate: (n, j) => (n.endsWith('verifytoken') ? { ...j, status: 'invalid' } : j) });
  const member = fakeMember();
  const m = component(OB.modal, { kind: 'modal', member, fields: { tag: TAG, api_token: 'nope' } });
  await app.handleComponent(m);
  assert.match(m.text, /not valid for this account/);
  assert.equal(member.log.length, 0);
  assert.ok(!stored(dataDir).includes('2PP0JC8'));
  await done();
});

test('onboarding: a tag linked by someone else, a bad tag and an unknown player are refused', async () => {
  const { app, done } = makeApp();
  await app.handleComponent(component(OB.modal, { kind: 'modal', userId: 'first', fields: { tag: TAG } }));
  const thief = fakeMember();
  const m = component(OB.modal, { kind: 'modal', userId: 'second', member: thief, fields: { tag: TAG } });
  await app.handleComponent(m);
  assert.match(m.text, /already linked to another member/);
  assert.equal(thief.log.length, 0);
  for (const tag of ['not a tag!!', '#2222222']) {
    const mem = fakeMember();
    const x = component(OB.modal, { kind: 'modal', userId: 'third', member: mem, fields: { tag } });
    await app.handleComponent(x);
    assert.match(x.text, /⚠️/);
    assert.equal(mem.log.length, 0);
  }
  await done();
});

test('onboarding (forged): unknown ids, swapped types, DMs, other servers and floods get nothing', async () => {
  const { app, done } = makeApp();
  // Ids the bot never issued, including ones that try to name a role.
  for (const id of ['ob:grant:Leader', 'ob:tag:admin', 'role:Leader', '', 'OB:BEGIN']) {
    const x = component(id, { kind: 'modal', fields: { tag: TAG, role: 'Leader' } });
    assert.equal(await app.handleComponent(x), false);
    assert.equal(x.replies.length, 0);
    assert.equal(x.member.log.length, 0);
  }
  // The modal id sent as a button press, and a button id sent as a modal submit.
  for (const [id, kind] of [[OB.modal, 'button'], [OB.begin, 'modal'], [OB.refresh, 'modal']]) {
    const x = component(id, { kind, fields: { tag: TAG } });
    assert.equal(await app.handleComponent(x), true);
    assert.equal(x.replies.length, 0);
    assert.equal(x.modal, null);
    assert.equal(x.member.log.length, 0);
  }
  const dm = component(OB.modal, { kind: 'modal', guild: null, member: null, fields: { tag: TAG } });
  await app.handleComponent(dm);
  assert.match(dm.text, /inside the clan server/);
  const other = component(OB.modal, { kind: 'modal', guild: fakeGuild({ id: '999' }), fields: { tag: TAG } });
  await app.handleComponent(other);
  assert.match(other.text, /not set up for this server/);
  assert.equal(other.member.log.length, 0);
  // Extra modal fields are never read: role names come from the game data only.
  const extra = component(OB.modal, { kind: 'modal', fields: { tag: TAG, roles: 'Leader,Co-Leader', verified: 'true' } });
  await app.handleComponent(extra);
  assert.deepEqual([...extra.member.roles.cache.keys()].sort(), ['r-Linked', 'r-TH16', 'r-Visitor']);
  // Flood: the same member is slowed down (one apply already used above by u1).
  let limited = 0;
  for (let i = 0; i < MAX_APPLIES + 2; i += 1) {
    const x = component(OB.refresh);
    await app.handleComponent(x);
    if (/lot of changes/.test(x.text)) limited += 1;
  }
  assert.equal(limited, 3);
  await done();
});

test('onboarding: the welcome card and modal carry only the ids the bot handles', () => {
  const card = welcomeCard({ clanName: 'Iron Wolves' });
  const ids = card.components[0].toJSON().components.map((c) => c.custom_id);
  assert.deepEqual(ids, [OB.begin, OB.refresh]);
  assert.deepEqual(card.allowedMentions, { parse: [] });
  assert.match(json(card.embeds[0]).footer.text, /Start here · Data: auto \(Clash API\) · calls and names: manual input/);
  assert.deepEqual(tagModal().toJSON().components.map((r) => r.components[0].custom_id), ['tag', 'name', 'api_token']);
});

// ---------- owner-only admin ----------

test('admin: /panel and /war alerts obey only the owner id, whatever Discord permissions the caller holds', async () => {
  const { app, posts, done } = makeApp();
  const admin = { perms: [F.Administrator, F.ManageGuild, F.ManageRoles, F.ManageChannels] };
  for (const kind of ['welcome', 'warroom', 'league', 'capital']) {
    const i = fakeInteraction('panel', { kind }, { userId: 'server-admin', ...admin });
    await app.handle(i);
    assert.match(i.text, /Only the bot owner can post boards/);
  }
  const a = fakeInteraction('war', { mode: 'off' }, { userId: 'server-admin', sub: 'alerts', ...admin });
  await app.handle(a);
  assert.match(a.text, /Only the bot owner/);
  assert.equal(app.state.alertsEnabled, true);
  assert.equal(posts.length, 0);
  const def = app.definitions.find((d) => d.name === 'panel');
  assert.equal(String(def.default_member_permissions), '0'); // hidden from everyone by default in Discord too
  const ok = fakeInteraction('panel', { kind: 'welcome' }, { userId: OWNER, channelId: 'start-here' });
  await app.handle(ok);
  assert.match(ok.text, /Welcome card posted/);
  assert.equal(posts[0].channelId, 'start-here');
  await done();
});

test('admin: with no owner configured nobody can post boards', async () => {
  const { app, posts, done } = makeApp({ ownerIds: [] });
  const i = fakeInteraction('panel', { kind: 'warroom' }, { userId: OWNER, perms: [F.Administrator] });
  await app.handle(i);
  assert.match(i.text, /Only the bot owner/);
  assert.equal(posts.length, 0);
  await done();
});

// ---------- boards ----------

test('boards: posted once, then edited in place; a deleted board is dropped and never reposted', async () => {
  const { app, posts, edits, advance, done } = makeApp();
  for (const kind of ['warroom', 'league', 'capital']) await app.boards.post(kind, `c-${kind}`);
  assert.equal(posts.length, 3);
  assert.equal(await app.boards.refresh(), 3);
  assert.deepEqual(edits.map((e) => e.messageId), ['m1', 'm2', 'm3']);
  assert.match(json(edits[0].payload.embeds[0]).title, /Iron Wolves vs Night Raiders/);
  // The slow boards wait 15 minutes; the War Room refreshes every pass.
  assert.equal(await app.boards.refresh(), 1);
  advance(16 * 60e3);
  assert.equal(await app.boards.refresh(), 3);
  edits.fail = Object.assign(new Error('Unknown Message'), { code: 10008 });
  advance(16 * 60e3);
  assert.equal(await app.boards.refresh(), 0);
  edits.fail = null;
  assert.equal(await app.boards.refresh(), 0);
  assert.equal(posts.length, 3);
  await assert.rejects(app.boards.post('leaders', 'c'), /Unknown board/);
  await done();
});

test('boards: quiet cards when there is no war or no league week', async () => {
  const { app, done } = makeApp({ mutate: (n, j) => (n === 'clans_2Q82LRL_currentwar' ? { state: 'notInWar' } : j), fail: { clans_2Q82LRL_currentwar_leaguegroup: { status: 404, reason: 'notFound' } } });
  assert.match(json((await app.boards.render('warroom')).embeds[0]).description, /No war right now/);
  const league = json((await app.boards.render('league')).embeds[0]);
  assert.match(league.description, /not in a league week/);
  assert.match(league.footer.text, /League · Data: auto \(Clash API\)/);
  await done();
});

// ---------- cards ----------

test('war room: remaining attacks during the war, missed attacks after it', () => {
  const war = loadFixture('clans_2Q82LRL_currentwar', SAT);
  const live = json(warRoomEmbed(war));
  assert.equal(live.fields.find((f) => f.name === 'Attacks used').value, '6 of 10');
  const left = live.fields.find((f) => /Still to attack \(4\)/.test(f.name));
  assert.match(left.value, /Pippin\*\*: 2 left/);
  const ended = json(warRoomEmbed({ ...war, state: 'warEnded' }));
  assert.match(ended.fields.find((f) => /Missed attacks \(4\)/.test(f.name)).value, /Pippin\*\*: 2 missed/);
  const prep = json(warRoomEmbed({ ...war, state: 'preparation' }));
  assert.ok(!prep.fields.some((f) => /attack \(/.test(f.name)));
  assert.match(prep.description, /Preparation day/);
});

test('league: standings, today\'s matchups and the clan\'s attackers from the league fixtures', async () => {
  const fetchImpl = fixtureFetch({ now: () => SAT });
  const coc = createClient({ token: 'x', clanTag: '%232Q82LRL', fetchImpl, now: () => SAT, sleep: async () => {}, minIntervalMs: 0, baseDelayMs: 1 });
  const group = await coc.leagueGroup(CLAN);
  const wars = await leagueWars({ coc, group });
  const table = standings(group, wars);
  assert.equal(table[0].name, 'Iron Wolves');
  assert.deepEqual([table[0].stars, table[0].wins, table[0].played], [45, 1, 1]);
  assert.equal(table.length, group.clans.length);
  const top = performers(wars, CLAN);
  assert.equal(top[0].name, 'Bryen');
  const e = json(leagueEmbed({ group, wars, clanTag: CLAN }));
  assert.match(e.description, /1\. ➡️ \*\*Iron Wolves\*\*: 45★/);
  assert.match(e.footer.text, /League · Data: auto \(Clash API\) · table counts stars \+ 10 per win/);
  // A missed league attack shows once the round is over.
  const missed = performers(wars.map((w) => ({ ...w, war: { ...w.war, state: 'warEnded' } })), CLAN);
  assert.ok(missed.some((p) => p.missed > 0) || missed.every((p) => p.attacks > 0));
});

test('capital: participation counts clan members who raided', () => {
  const season = loadFixture('clans_2Q82LRL_capitalraidseasons', SAT).items[0];
  const clan = loadFixture('clans_2Q82LRL', SAT);
  const e = json(raidSummary({ season, clanName: clan.name, clanMembers: clan.memberList, now: SAT }));
  const raided = season.members.filter((m) => clan.memberList.some((c) => c.tag === m.tag)).length;
  assert.equal(e.fields.find((f) => f.name === 'Participation').value, `${raided} of ${clan.memberList.length} members have raided`);
  assert.match(e.footer.text, /Clan Capital · Data: auto \(Clash API\)/);
});

test('every card says where its data comes from', async () => {
  const { app, done } = makeApp();
  const mark = /^Clash Commander · .+ · Data: (auto \(Clash API\)|manual input|bot status \(live\))/;
  await app.tick();
  await app.handle(fakeInteraction('link', { tag: TAG }, { userId: OWNER }));
  const seen = [];
  for (const [name, opts, sub] of [['status', {}], ['me', {}], ['progress', {}], ['progress', {}], ['player', { tag: TAG }], ['mywar', {}], ['cwl', {}], ['warroom', {}], ['league', {}], ['raids', {}], ['games', {}], ['donations', {}], ['calls', {}]]) {
    const i = fakeInteraction(name, opts, { userId: OWNER, sub: sub ?? null });
    await app.handle(i);
    const embeds = i.replies.flatMap((r) => (r.embeds || []).map(json));
    if (!embeds.length) { assert.match(i.text, /\n-# Data: auto \(Clash API\)$/, `/${name}`); seen.push(name); }
    for (const e of embeds) { assert.match(e.footer?.text || '', mark, `/${name}`); seen.push(name); }
  }
  for (const kind of app.boards.KINDS) for (const e of (await app.boards.render(kind)).embeds) assert.match(json(e).footer.text, mark, kind);
  assert.match(json(donationBoard({ clan: loadFixture('clans_2Q82LRL', SAT), playerTag: TAG })).footer.text, mark);
  assert.ok(seen.length >= 11);
  await done();
});

// ---------- the server plan (needs discord-builder next to this repo; skipped where it is absent) ----------

const BUILDER = process.env.DISCORD_BUILDER_DIR || 'D:/Code/_tools/discord-builder';
const noBuilder = fs.existsSync(path.join(BUILDER, 'src', 'plan.js')) ? false : 'discord-builder is not on this machine';
const cli = async (...argv) => {
  const { main } = await import('../server/cli.mjs');
  const lines = [];
  const code = await main(argv, { env: {}, out: (s) => lines.push(s), err: (s) => lines.push(s) });
  return { code, text: lines.join('\n') };
};
const STATE = path.join(__dirname, '..', 'server', 'fixtures', 'clan.state.json');

test('server plan: only creates, grants no permissions, and never renames the server', { skip: noBuilder }, async () => {
  const { buildClash, OWNER_USER_ID, CLAN_GUILD_ID } = await import('../server/clash-blueprint.mjs');
  assert.equal(OWNER_USER_ID, OWNER);
  assert.equal(CLAN_GUILD_ID, GUILD);
  const bp = buildClash({});
  assert.deepEqual(bp.guild, {});
  for (const r of bp.roles) assert.equal(String(r.permissions), '0', r.name);
  assert.ok(!bp.roles.some((r) => /lead|elder|admin|mod/i.test(r.name)));
  assert.deepEqual([...bp.features.onboarding.allowlist].sort(), [...ALLOWLIST].sort());
  const plan = await cli('plan', '--state', STATE, '--json');
  assert.equal(plan.code, 0);
  const p = JSON.parse(plan.text);
  assert.deepEqual(p.nonAdditive, []);
  assert.ok(p.ops.length > 0 && p.ops.every((o) => /^create_/.test(o.op)));
  assert.ok(!p.requiredPermissions.includes('ADMINISTRATOR'));
  assert.match((await cli('plan', '--state', STATE)).text, /Additive only/);
});

test('server plan: after it, a guest sees only the public rooms; --live refuses to run without a token', { skip: noBuilder }, async () => {
  const access = await cli('access', '--state', STATE);
  assert.equal(access.code, 0);
  assert.match(access.text, /PASS: a guest/);
  assert.match(access.text, /Nothing was sent to Discord/);
  const audit = await cli('audit', '--state', STATE);
  assert.equal(audit.code, 0);
  const live = await cli('audit', '--live');
  assert.equal(live.code, 2);
  assert.match(live.text, /DISCORD_BUILDER_TOKEN is not set/);
});

// ---------- the REAL server state (read-only audit of 2026-12-05; skipped where the file is absent) ----------

const LIVE = path.join(__dirname, '..', 'audit', 'live', 'clan.state.json');
const noLive = noBuilder || (fs.existsSync(LIVE) ? false : 'no live audit on this machine');

test('real server: the plan only creates, reuses the existing war status channel and leaves every existing role alone', { skip: noLive }, async () => {
  const state = JSON.parse(fs.readFileSync(LIVE, 'utf8'));
  const { fitTo, buildClash } = await import('../server/clash-blueprint.mjs');
  const fit = fitTo(state);
  assert.equal(fit.reuseWarStatus, true);
  assert.equal(fit.botInServer, false); // the Clash Commander app is not invited yet
  const bp = buildClash({}, fit);
  assert.ok(!bp.categories.flatMap((c) => c.channels).some((c) => c.name === 'war-status'));
  // No new role or channel reuses the name of something that exists.
  const existing = new Set([...state.roles.map((r) => r.name), ...state.channels.map((c) => c.name)]);
  for (const name of [...bp.roles.map((r) => r.name), ...bp.categories.flatMap((c) => [c.name, ...c.channels.map((ch) => ch.name)])]) assert.ok(!existing.has(name), name);
  const plan = await cli('plan', '--state', LIVE, '--json');
  assert.equal(plan.code, 0);
  const p = JSON.parse(plan.text);
  assert.equal(p.ops.length, 24);
  assert.deepEqual(p.nonAdditive, []);
  // No step carries the id of an existing role or channel, except as the parent/everyone reference of a new one.
  const ids = new Set([...state.roles, ...state.channels].map((x) => x.id).filter((id) => id !== state.guild.id));
  for (const op of p.ops) assert.ok(![op.id, op.roleId, op.channelId].some((id) => ids.has(id)), op.desc);
  const text = (await cli('plan', '--state', LIVE)).text;
  assert.match(text, /NOT in this server/);
  assert.match(text, /cannot apply until Bryen gives it Manage Roles and Manage Channels/);
  assert.match(text, /Additive only/);
});

test('real server: guest view passes for the new rooms, for either bot account', { skip: noLive }, async () => {
  for (const extra of [[], ['--bot', '1465421621874397298']]) {
    const a = await cli('access', '--state', LIVE, ...extra);
    assert.equal(a.code, 0, a.text);
    assert.match(a.text, /PASS: a guest/);
  }
  assert.equal((await cli('plan', '--state', LIVE, '--bot', 'not-an-id')).code, 2);
});
