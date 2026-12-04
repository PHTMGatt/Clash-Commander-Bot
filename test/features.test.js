// Companion features: raid weekend, Clan Games, donations, base calls, and the fixture smoke run.
// Stubs and fixtures only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { raidLine, raidSummary, minutesLeft } = require('../src/raids');
const { donationBoard } = require('../src/donations');
const { createGamesTracker, gamesWindow, gamesEmbed } = require('../src/games');
const { createCalls, callsEmbed, MAX_BOARDS } = require('../src/calls');
const { createReminders, raidWeekendPossible, liveWar } = require('../src/reminders');
const { handleCompanion } = require('../src/companion');
const { createLinks } = require('../src/links');
const { loadFixture, fakeInteraction } = require('./helpers/fakes');
const { runSmoke } = require('../scripts/smoke');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-feat-'));
const SAT = Date.UTC(2026, 11, 5, 12); // Saturday
const ME = '#2PP0JC8';
const CLAN = '#2Q82LRL';
const fx = (name, now = SAT) => loadFixture(name, now);
const json = (e) => JSON.stringify(e.toJSON());

test('raids: attacks used and left, bonus attack included; unlisted members have 5', () => {
  const season = fx('clans_2Q82LRL_capitalraidseasons').items[0];
  assert.deepEqual(raidLine(season, ME), { used: 4, limit: 6, left: 2, looted: 142900, listed: true });
  assert.equal(raidLine(season, '#9RJC0UV').left, 0);
  assert.deepEqual(raidLine(season, '#LQG28PY'), { used: 0, limit: 5, left: 5, looted: 0, listed: false });
  assert.equal(minutesLeft(season, SAT), 80);
  assert.equal(minutesLeft({}, SAT), null);
});

test('raids: summary shows loot, top raiders and who still has attacks; ended weekends show medals', () => {
  const season = fx('clans_2Q82LRL_capitalraidseasons').items[0];
  const clanMembers = fx('clans_2Q82LRL').memberList;
  const live = json(raidSummary({ season, clanName: 'Iron Wolves', playerTag: ME, clanMembers, now: SAT }));
  assert.match(live, /612,400/);
  assert.match(live, /1\. \*\*Thorin\*\*: 201,300 \(6\/6\)/);
  assert.match(live, /Still have attacks \(2\)/);
  assert.match(live, /Bryen: 2 left\\n• Pippin: not started/);
  assert.doesNotMatch(live, /Eowyn: \d left/);
  const ended = json(raidSummary({ season: { ...season, state: 'ended', offensiveReward: 300, defensiveReward: 120 }, clanName: 'Iron Wolves', playerTag: ME }));
  assert.match(ended, /Raid medals \(each\)","value":"420"/);
  assert.doesNotMatch(ended, /Still have attacks/);
  assert.match(json(raidSummary({ season: undefined, clanName: 'X' })), /No raid weekend found/);
});

function raidRig({ season, now = SAT, tags = [ME] }) {
  const dms = [];
  const fired = new Set();
  const coc = {
    player: async () => fx('players_2PP0JC8'),
    clanWar: async () => ({ state: 'notInWar' }),
    leagueGroup: async () => { throw Object.assign(new Error('nf'), { status: 404 }); },
    capitalRaids: async () => ({ items: season ? [season] : [] }),
  };
  let clock = now;
  const remind = createReminders({ coc, links: { reminderUsers: () => [{ id: 'u1', tags }] }, fired, log: { warn() {} }, now: () => clock, sendDM: async (id, c) => dms.push(c) });
  return { remind, dms, fired, setNow: (t) => { clock = t; } };
}

test('raid reminders: one DM at 8h and one at 90m, none when done, ended or on a weekday', async () => {
  const base = fx('clans_2Q82LRL_capitalraidseasons').items[0];
  const cocTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');
  const endsIn = (m) => ({ ...base, endTime: cocTime(SAT + m * 60e3) });

  const early = raidRig({ season: endsIn(600) });
  assert.equal(await early.remind(), 0); // 10h left: too early

  const r = raidRig({ season: endsIn(400) });
  assert.equal(await r.remind(), 1);
  assert.match(r.dms[0], /Bryen\*\*: 2 raid attacks left in \*\*Iron Wolves\*\*'s raid weekend, ends in 6h 40m/);
  assert.equal(await r.remind(), 0); // deduped
  r.setNow(SAT + 320 * 60e3); // 80m left
  assert.equal(await r.remind(), 1);
  assert.equal(await r.remind(), 0);

  const done = raidRig({ season: { ...endsIn(60), members: [{ tag: ME, attacks: 6, attackLimit: 5, bonusAttackLimit: 1 }] } });
  assert.equal(await done.remind(), 0);
  assert.equal(await raidRig({ season: { ...endsIn(60), state: 'ended' } }).remind(), 0);
  assert.equal(await raidRig({ season: null }).remind(), 0);

  const wed = Date.UTC(2026, 11, 9, 12);
  assert.equal(raidWeekendPossible(wed), false);
  assert.equal(raidWeekendPossible(SAT), true);
  assert.equal(raidWeekendPossible(Date.UTC(2026, 11, 4, 6)), false); // Friday before 07:00 UTC
  assert.equal(raidWeekendPossible(Date.UTC(2026, 11, 7, 6)), true); // Monday before 07:00 UTC
  assert.equal(await raidRig({ season: endsIn(60), now: wed }).remind(), 0); // weekday: the raid API is not even asked
});

test('donations: sorted board, ratio, own rank when outside the top, zero-donors counted', () => {
  const clan = fx('clans_2Q82LRL');
  const top = json(donationBoard({ clan, playerTag: ME }));
  assert.match(top, /1\. \*\*Thorin\*\*: 3,120 given · 410 recv \(7\.61\)\\n2\. ➡️ \*\*Bryen\*\*/);
  assert.match(top, /6,920 given · 4,670 received/);
  assert.match(top, /1 member has not donated yet/);
  const small = json(donationBoard({ clan, playerTag: '#LQG28PY', top: 2 }));
  assert.match(small, /"name":"You","value":"#5 \*\*Pippin\*\*: 0 given · 640 recv \(0\.00\)"/);
  assert.match(json(donationBoard({ clan: { name: 'Empty', memberList: [] } })), /No members found/);
});

test('games: window follows the usual schedule and can be overridden', () => {
  const w = gamesWindow(Date.UTC(2026, 11, 23, 10));
  assert.deepEqual([w.key, w.active, w.ended], ['2026-12', true, false]);
  assert.equal(new Date(w.end).toISOString(), '2026-12-28T08:00:00.000Z');
  const before = gamesWindow(Date.UTC(2026, 11, 5));
  assert.deepEqual([before.active, before.ended, new Date(before.nextStart).toISOString()], [false, false, '2026-12-22T08:00:00.000Z']);
  const after = gamesWindow(Date.UTC(2026, 11, 30));
  assert.deepEqual([after.active, after.ended, new Date(after.nextStart).toISOString()], [false, true, '2027-01-22T08:00:00.000Z']);
  assert.equal(gamesWindow(Date.UTC(2026, 11, 21, 10), { startDay: 21, endDay: 27 }).active, true);
});

test('games: points = achievement now minus the baseline before the event; late baselines are marked partial; survives restart', () => {
  const file = path.join(tmp(), 'games.json');
  const p = (value, over = {}) => ({ tag: ME, name: 'Bryen', clan: { tag: CLAN, name: 'Iron Wolves' }, achievements: [{ name: 'Games Champion', value }], ...over });
  const day = (d, h = 10) => Date.UTC(2026, 11, d, h);
  let g = createGamesTracker(file);
  assert.equal(g.observe({ tag: ME, name: 'x', achievements: [] }, day(21)), false); // no achievement: nothing stored
  g.observe(p(100000), day(21));
  assert.equal(g.pointsFor(ME, day(21)), null);
  g.observe(p(100000), day(22, 9)); // event started an hour ago, nothing earned yet
  g.observe(p(101500), day(23));
  assert.deepEqual([g.pointsFor(ME, day(23)).points, g.pointsFor(ME, day(23)).partial], [1500, false]);

  // A clanmate first seen mid-event: counted from now on, flagged.
  g.observe(p(50000, { tag: '#8YQ2LRG', name: 'Thorin' }), day(24));
  g.observe(p(54000, { tag: '#8YQ2LRG', name: 'Thorin' }), day(25));
  g = createGamesTracker(file); // restart
  const board = g.board(CLAN, day(25));
  assert.deepEqual(board.map((b) => [b.name, b.points, b.partial]), [['Thorin', 4000, true], ['Bryen', 1500, false]]);

  // A late sample just after the end still counts; a later month starts clean.
  g.observe(p(104000), day(28, 9));
  assert.equal(g.pointsFor(ME, day(28, 9)).points, 4000);
  g.observe(p(104000), Date.UTC(2027, 0, 21, 10));
  g.observe(p(104700), Date.UTC(2027, 0, 23, 10));
  assert.equal(g.pointsFor(ME, Date.UTC(2027, 0, 23, 10)).points, 700);

  const e = json(gamesEmbed({ player: p(0), mine: { points: 1500, partial: true }, board, window: gamesWindow(day(25)) }));
  assert.match(e, /\*\*1,500\*\* points \(counting started mid-event/);
  assert.match(e, /1\. \*\*Thorin\*\*: 4,000\+/);
});

test('calls: claim rules (exists, not 3-starred, in lineup, not taken, limit per account)', () => {
  const war = fx('clans_2Q82LRL_currentwar');
  const c = createCalls(path.join(tmp(), 'calls.json'));
  const me = { tag: ME, name: 'Bryen', discordId: 'u1' };
  const gimli = { tag: '#PYL9Q02', name: 'Gimli', discordId: 'u2' };
  assert.equal(c.claim(CLAN, war, 5, me).enemy.name, 'Shagrat');
  assert.throws(() => c.claim(CLAN, war, 5, gimli), /already called by \*\*Bryen\*\*/);
  assert.throws(() => c.claim(CLAN, war, 1, gimli), /already 3-starred/);
  assert.throws(() => c.claim(CLAN, war, 6, gimli), /no enemy base #6 in this war \(1-5\)/);
  assert.throws(() => c.claim(CLAN, war, 2, { tag: '#QQQ', name: 'Stranger', discordId: 'u3' }), /not in this war's lineup/);
  assert.throws(() => c.claim(CLAN, { ...war, state: 'warEnded' }, 2, gimli), /over/);
  c.claim(CLAN, war, 5, me); // re-calling your own base is fine
  c.claim(CLAN, war, 4, me);
  assert.throws(() => c.claim(CLAN, war, 2, me), /already holds 2 calls \(bases #4, #5\)/); // attacksPerMember = 2
  assert.equal(c.claim(CLAN, war, 2, gimli).base, 2);
  try { c.claim(CLAN, war, 6, me); } catch (e) { assert.equal(e.status, 400); }
});

test('calls: only the caller or a moderator can free a call; the board persists and old boards expire', () => {
  const file = path.join(tmp(), 'calls.json');
  const war = fx('clans_2Q82LRL_currentwar');
  let c = createCalls(file);
  c.claim(CLAN, war, 5, { tag: ME, name: 'Bryen', discordId: 'u1' });
  assert.match(c.release(CLAN, war, 5, { discordId: 'u2' }).reason, /only they \(or a moderator\)/);
  assert.match(c.release(CLAN, war, 4, { discordId: 'u1' }).reason, /no call/);
  c = createCalls(file); // restart
  const e = json(callsEmbed({ war, board: c.board(CLAN, war) }));
  assert.match(e, /\*\*#5\*\* TH14 Shagrat: 📌 \*\*Bryen\*\* · no hits/);
  assert.match(e, /\*\*#2\*\* TH16 Bolg: open · ★★☆ 81%/);
  assert.match(e, /2 open bases/);
  assert.equal(c.release(CLAN, war, 5, { discordId: 'u2', force: true }).removed, true);
  assert.deepEqual(c.board(CLAN, war).calls, {});
  // A different war is a different board.
  assert.deepEqual(c.board(CLAN, { ...war, startTime: 'other' }).calls, {});
  let t = 0;
  const many = createCalls(file, { now: () => (t += 1) });
  for (let i = 0; i < MAX_BOARDS + 5; i += 1) many.claim(CLAN, { ...war, startTime: `w${i}` }, 5, { tag: ME, name: 'Bryen', discordId: 'u1' });
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).length, MAX_BOARDS);
  assert.deepEqual(Object.keys(many.board(CLAN, { ...war, startTime: 'w0' }).calls), []);
});

test('calls: a CWL round in preparation can be planned; other commands still need inWar', async () => {
  const prep = { state: 'preparation', startTime: 'p1', clan: { tag: CLAN, members: [] }, opponent: { tag: '#9VUCJ02', members: [] } };
  const coc = { clanWar: async () => ({ state: 'notInWar' }), leagueGroup: async () => ({ rounds: [{ warTags: ['#8QJ2CUV'] }] }), cwlWar: async () => prep };
  assert.equal(await liveWar(coc, CLAN), null);
  const w = await liveWar(coc, CLAN, { includePrep: true });
  assert.deepEqual([w.state, w.isCwl], ['preparation', true]);
});

test('commands: new features answer clearly when the clan or tracker is missing, and never leak a bug', async (t) => {
  t.mock.method(console, 'error', () => {});
  const links = createLinks(path.join(tmp(), 'l.json'));
  links.link('u1', ME);
  const noClan = { player: async () => ({ ...fx('players_2PP0JC8'), clan: undefined }) };
  for (const name of ['raids', 'donations', 'calls']) {
    const i = fakeInteraction(name);
    await handleCompanion(i, { coc: noClan, links, calls: {}, games: {} });
    assert.match(i.text, /Bryen\*\* is not in a clan/, name);
  }
  const off = fakeInteraction('games');
  await handleCompanion(off, { coc: noClan, links });
  assert.match(off.text, /not running/);
  const priv = fakeInteraction('raids');
  await handleCompanion(priv, { coc: { player: async () => fx('players_2PP0JC8'), capitalRaids: async () => { throw Object.assign(new Error('Clash API 403'), { status: 403, reason: 'accessDenied' }); }, clan: async () => ({}) }, links });
  assert.match(priv.text, /refused/);
  const bug = fakeInteraction('donations');
  await handleCompanion(bug, { coc: { player: async () => fx('players_2PP0JC8'), clan: async () => null.x }, links });
  assert.match(bug.text, /Something went wrong on my side/);
  assert.doesNotMatch(bug.text, /null|properties/);
});

test('smoke: the whole bot passes against the fixtures', async () => {
  const lines = [];
  const r = await runSmoke({ out: (l) => lines.push(l) });
  assert.equal(r.ok, true, lines.filter((l) => l.startsWith('✖')).join('\n'));
  assert.ok(r.total >= 35);
});
