// Polish and 24/7 readiness: one look for every card (colour, footer, timestamp), no pings anywhere,
// permanent DM refusals are not retried forever, and a clean, bounded shutdown.
// Fixtures and fakes only: nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { GatewayIntentBits, PermissionFlagsBits } = require('discord.js');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { createReminders } = require('../src/reminders');
const { warStatusEmbed, warStatsEmbed, alertEmbed } = require('../src/war');
const { COLOR } = require('../src/style');
const { clientOptions, createShutdown, createPollLoop } = require('../src/runtime');
const { fixtureFetch, fakeInteraction, loadFixture } = require('./helpers/fakes');

const SAT = Date.UTC(2026, 11, 5, 12);
const OWNER = '545066022655229955';
const TAG = '#2PP0JC8';
const quiet = { warn() {}, error() {}, log() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-polish-'));
const json = (e) => (e.toJSON ? e.toJSON() : e);
const PALETTE = new Set(Object.values(COLOR));

function makeApp() {
  const posts = [];
  const config = { cocToken: 'k', clanTag: '%232Q82LRL', alertsChannelId: '111111111111111111', alertMinutes: [720, 120, 30], pollSeconds: 180, ownerIds: [OWNER], gamesSchedule: {}, commandsChannelId: '', dataDir: tmp() };
  const coc = createClient({ token: 'k', clanTag: config.clanTag, fetchImpl: fixtureFetch({ now: () => SAT }), minIntervalMs: 0, now: () => SAT });
  const app = createApp({ config, coc, now: () => SAT, log: quiet, sendTo: async (channelId, payload) => { posts.push({ channelId, payload }); return { id: 'm1' }; }, sendDM: async () => {}, editMessage: async () => {} });
  return { app, posts, config };
}

function assertCard(e, where) {
  const j = json(e);
  assert.match(j.footer?.text || '', /^Clash Commander · /, `${where}: footer`);
  assert.ok(PALETTE.has(j.color), `${where}: colour ${j.color} is not from the palette`);
  assert.ok(j.timestamp && !Number.isNaN(Date.parse(j.timestamp)), `${where}: timestamp`);
}

test('cards: every embed the bot can send has the palette colour, the Clash Commander footer and a timestamp', async () => {
  const { app, posts } = makeApp();
  await app.tick();
  await app.handle(fakeInteraction('link', { tag: TAG }, { userId: OWNER }));
  let n = 0;
  for (const [name, opts, sub] of [['status', {}], ['player', { tag: TAG }], ['cwl', {}], ['warroom', {}], ['league', {}], ['raids', {}], ['games', {}], ['donations', {}], ['calls', {}], ['war', {}, 'status'], ['war', {}, 'stats']]) {
    const i = fakeInteraction(name, opts, { userId: OWNER, sub: sub ?? null });
    await app.handle(i);
    for (const e of i.replies.flatMap((r) => r.embeds || [])) { assertCard(e, `/${name}`); n += 1; }
  }
  for (const p of posts) for (const e of p.payload.embeds || []) { assertCard(e, `post to ${p.channelId}`); n += 1; }
  for (const kind of app.boards.KINDS) for (const e of (await app.boards.render(kind)).embeds) { assertCard(e, kind); n += 1; }
  const war = loadFixture('clans_2Q82LRL_currentwar', SAT);
  for (const e of [warStatusEmbed(war), warStatsEmbed(war), alertEmbed(war, 30)]) { assertCard(e, 'war'); n += 1; }
  assert.ok(n >= 15, `only ${n} cards checked`);
  await app.stop();
});

test('cards: /whoami is a branded card too', async () => {
  const { app } = makeApp();
  const me = { user: { tag: 'Clash Commander#0001' }, permissions: PermissionFlagsBits.SendMessages | PermissionFlagsBits.ViewChannel, roles: { cache: { map: (f) => [{ name: 'Clash Commander' }].map(f) } } };
  const i = fakeInteraction('whoami', {}, { userId: OWNER, guild: { name: '#1 Clan', members: { me } } });
  await app.handle(i);
  const [e] = i.replies.flatMap((r) => r.embeds || []);
  assert.ok(e, i.text);
  assertCard(e, '/whoami');
  await app.stop();
});

test('cards: no user-facing text in src/ mentions the old bot name', () => {
  const dir = path.join(__dirname, '..', 'src');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    assert.ok(!/war\s*oracle/i.test(code), `${f} mentions War Oracle`);
  }
});

test('no pings: the Discord client defaults to allowed_mentions parse [] and Guilds only', () => {
  const o = clientOptions();
  assert.deepEqual(o.allowedMentions, { parse: [], repliedUser: false });
  assert.deepEqual(o.intents, [GatewayIntentBits.Guilds]);
});

test('no pings: channel alerts carry allowedMentions parse [] themselves', async () => {
  const { app, posts } = makeApp();
  await app.tick();
  assert.ok(posts.length >= 1, 'the fixture war should be due for an alert');
  for (const p of posts) assert.deepEqual(p.payload.allowedMentions, { parse: [] });
  await app.stop();
});

const cocTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');
function dmRig(error) {
  const now = Date.now();
  const warNow = { state: 'inWar', attacksPerMember: 2, startTime: cocTime(now - 20 * 3600e3), endTime: cocTime(now + 25 * 60e3), clan: { tag: '#C', name: 'C', members: [{ tag: TAG, name: 'Bryen', mapPosition: 1, attacks: [] }] }, opponent: { name: 'Rivals', members: [] } };
  const coc = { player: async () => ({ tag: TAG, name: 'Bryen', clan: { tag: '#C', name: 'C' } }), clanWar: async () => warNow, leagueGroup: async () => { throw Object.assign(new Error('nf'), { status: 404 }); } };
  let attempts = 0;
  const warns = [];
  const remind = createReminders({ coc, links: { reminderUsers: () => [{ id: 'u1', tags: [TAG] }] }, fired: new Set(), raidThresholds: [], log: { warn: (...a) => warns.push(a.join(' ')) },
    sendDM: async () => { attempts += 1; throw error; } });
  return { remind, warns, attempts: () => attempts };
}

test('reminders: a member whose DMs are closed (Discord 50007) is not retried every pass', async () => {
  const r = dmRig(Object.assign(new Error('Cannot send messages to this user'), { code: 50007 }));
  await r.remind(); await r.remind(); await r.remind();
  assert.equal(r.attempts(), 1, 'one try per war threshold, not one per poll');
  // A temporary failure (Discord down) is still retried.
  const t = dmRig(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));
  await t.remind(); await t.remind();
  assert.equal(t.attempts(), 2);
});

test('shutdown: SIGTERM stops the loop, waits for the app, logs out once and exits 0', async () => {
  const order = [];
  const exits = [];
  const shutdown = createShutdown({
    stopLoop: () => order.push('loop'),
    app: { stop: async () => { order.push('app'); } },
    client: { destroy: async () => { order.push('client'); } },
    exit: (c) => exits.push(c), log: quiet, hardMs: 1000,
  });
  await Promise.all([shutdown('SIGTERM'), shutdown('SIGTERM')]);
  assert.deepEqual(order, ['loop', 'app', 'client']);
  assert.deepEqual(exits, [0]);
});

test('shutdown: a hung stop is cut off by the hard timeout with a failure code', async () => {
  const exits = [];
  const shutdown = createShutdown({ stopLoop() {}, app: { stop: () => new Promise(() => {}) }, client: { destroy: async () => {} }, exit: (c) => exits.push(c), log: quiet, hardMs: 30 });
  shutdown('SIGTERM');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(exits, [1]);
});

test('poll loop: a second ready event (gateway re-identify) never starts a second timer', () => {
  const timers = [];
  let ticks = 0;
  const loop = createPollLoop({ tick: () => { ticks += 1; }, everyMs: 1000, setIntervalImpl: (f, ms) => { timers.push(ms); return timers.length; }, clearIntervalImpl: () => {} });
  loop.start(); loop.start();
  assert.equal(timers.length, 1);
  assert.equal(ticks, 1);
  loop.stop(); loop.stop();
});

test('war room: a CWL round (the API sends no attacksPerMember) still shows who has to attack and who missed', () => {
  const { warRoomEmbed, warStatusEmbed: ws } = require('../src/war');
  const members = [{ tag: '#A', name: 'Ace', attacks: [{ stars: 3, destructionPercentage: 100 }] }, { tag: '#B', name: 'Bo' }];
  const round = { state: 'inWar', isCwl: true, endTime: cocTime(SAT + 3600e3), clan: { name: 'Iron Wolves', stars: 3, members }, opponent: { name: 'Night Raiders', stars: 0, members: [] } };
  const live = json(warRoomEmbed(round));
  assert.equal(live.fields.find((f) => f.name === 'Attacks used').value, '1 of 2');
  assert.match(live.fields.find((f) => /Still to attack/.test(f.name)).value, /Bo\*\*: 1 left/);
  const ended = json(warRoomEmbed({ ...round, state: 'warEnded' }));
  assert.match(ended.fields.find((f) => /Missed attacks \(1\)/.test(f.name)).value, /Bo/);
  assert.equal(json(ws(round)).fields.find((f) => f.name === 'Attacks per member').value, '1');
});

test('tags: a malformed percent sign is a clear "not a valid tag", not an internal error', async () => {
  const { displayTag } = require('../src/tags');
  assert.throws(() => displayTag('%E0%A4%A'), (e) => e.status === 400 && /not a valid Clash of Clans tag/.test(e.message));
  const { app } = makeApp();
  const i = fakeInteraction('player', { tag: '%' }, { userId: OWNER });
  await app.handle(i);
  assert.match(i.text, /not a valid Clash of Clans tag/);
  await app.stop();
});

test('poller: a lasting API refusal (403 key/IP) is logged once until it changes, and polling continues', async () => {
  const { createWarPoller } = require('../src/poller');
  const warns = [];
  const state = { alertsEnabled: true };
  let fail = { status: 403 };
  let calls = 0;
  let clock = Date.UTC(2026, 11, 7);
  const later = () => { clock += 3600e3; }; // past any backoff (max 15 minutes)
  const raw = createWarPoller({
    config: { cocToken: 's', clanTag: '%23A', alertMinutes: [30] }, state, sendTo: async () => {}, saveSnapshot: () => {}, log: { warn: (...a) => warns.push(a.join(' ')) },
    coc: { currentWar: async () => { calls += 1; if (fail) throw Object.assign(new Error(`Clash API ${fail.status} accessDenied.invalidIp`), fail); return { state: 'notInWar' }; } },
    now: () => clock,
  });
  const poll = async () => { await raw(); later(); };
  await poll(); await poll(); await poll();
  assert.equal(calls, 3);
  assert.equal(warns.length, 1);
  assert.equal(state.lastPoll.error, 'HTTP 403');
  fail = { status: 500 }; await poll();
  assert.equal(warns.length, 2, 'a different error is logged');
  fail = null; await poll();
  fail = { status: 500 }; await poll();
  assert.equal(warns.length, 3, 'after a good poll the same error is news again');
});
