// War intelligence (12-07): attack classification, live feed, matchup, end-of-war report, the
// home-war tracker (CWL-aware, restart-safe), poll backoff, raid weekend summary and health.
// Stubs and fixtures only: no network, no Discord.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const intel = require('../src/intel');
const { createWarTracker } = require('../src/tracker');
const { createWarPoller, homeWar } = require('../src/poller');
const { raidSummary } = require('../src/raids');
const { writeHeartbeat, checkHealth } = require('../src/health');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { fixtureFetch, fakeDiscord, cocTime } = require('./helpers/fakes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-intel-'));
const json = (e) => (e.toJSON ? e.toJSON() : e);
const text = (e) => { const j = json(e); return [j.title, j.description, ...(j.fields || []).map((f) => `${f.name}: ${f.value}`), j.footer?.text].join('\n'); };
const quiet = { warn() {}, error() {}, log() {} };

const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);
const atk = (attackerTag, defenderTag, stars, destructionPercentage, order) => ({ attackerTag, defenderTag, stars, destructionPercentage, order });

// Us: A(TH16 #1) B(TH15 #2) C(TH13 #3). Them: X(TH16 #1) Y(TH14 #2) Z(TH14 #3).
function war(state = 'inWar', over = {}) {
  return {
    state, attacksPerMember: 2, teamSize: 3,
    preparationStartTime: cocTime(T0 - 30 * 3600e3), startTime: cocTime(T0 - 6 * 3600e3), endTime: cocTime(T0 + 18 * 3600e3),
    clan: { tag: '#2Q82LRL', name: 'Iron Wolves', stars: 7, destructionPercentage: 81.5, members: [
      { tag: '#A', name: 'Ann', townhallLevel: 16, mapPosition: 1, attacks: [atk('#A', '#X', 2, 88, 1), atk('#A', '#Y', 3, 100, 5)] },
      { tag: '#B', name: 'Bob', townhallLevel: 15, mapPosition: 2, attacks: [atk('#B', '#Y', 1, 60, 2), atk('#B', '#X', 3, 100, 6)] },
      { tag: '#C', name: 'Cid', townhallLevel: 13, mapPosition: 3, attacks: [] },
    ] },
    opponent: { tag: '#9VUCJ02', name: 'Night Raiders', stars: 4, destructionPercentage: 60.2, members: [
      { tag: '#X', name: 'Xan', townhallLevel: 16, mapPosition: 1, attacks: [atk('#X', '#C', 3, 100, 3)] },
      { tag: '#Y', name: 'Yul', townhallLevel: 14, mapPosition: 2, attacks: [atk('#Y', '#A', 1, 45, 4)] },
      { tag: '#Z', name: 'Zed', townhallLevel: 14, mapPosition: 3, attacks: [] },
    ] },
    ...over,
  };
}

test('intel: attacks are classified fresh/cleanup, triples and the stars that really counted', () => {
  const a = intel.classifyAttacks(war());
  assert.deepEqual(a.map((x) => x.order), [1, 2, 3, 4, 5, 6]);
  const [annX, bobY, xC, yA, annY, bobX] = a;
  assert.deepEqual([annX.fresh, annX.newStars, annX.triple], [true, 2, false]);
  assert.deepEqual([bobY.fresh, bobY.newStars], [true, 1]);
  assert.equal(xC.side, 'them');
  assert.deepEqual([xC.triple, xC.thDiff], [true, -3]); // a TH16 tripled our TH13
  assert.deepEqual([annY.fresh, annY.newStars, annY.triple], [false, 2, true]);
  assert.deepEqual([bobX.fresh, bobX.newStars, bobX.thDiff], [false, 1, 1]); // cleanup triple, one TH up
  assert.equal(intel.attackLabel(bobX), 'cleanup triple');
  assert.equal(intel.attackLabel(annX), 'fresh hit, +2★');
  assert.match(intel.feedLine(bobX), /🌟 \*\*Bob\*\* \(#2 TH15\) → #1 Xan \(TH16\): ★★★ 100% · cleanup triple · ⬆️ 1 TH up/);
  assert.match(intel.feedLine(yA), /🛡️ Yul \(TH14\) hit our #1 \*\*Ann\*\* \(TH16\): ★☆☆ 45%/);
  // Attacks without data never crash it.
  assert.deepEqual(intel.classifyAttacks({}), []);
  assert.deepEqual(intel.classifyAttacks({ clan: { members: [{ attacks: [{}] }] } }).map((x) => x.stars), [0]);
});

test('intel: feed card batches only the new attacks and shows the score', () => {
  const fresh = intel.newAttacksSince(war(), 4);
  assert.deepEqual(fresh.map((x) => x.order), [5, 6]);
  const t = text(intel.feedEmbed(war(), fresh));
  assert.match(t, /War feed: Iron Wolves vs Night Raiders/);
  assert.match(t, /Iron Wolves \*\*7★\*\* 82% · Night Raiders \*\*4★\*\* 60%/);
  assert.match(t, /2 attacks by us · 2 triples · 0 against us/);
  assert.match(t, /Clash Commander · War Feed · Data: auto \(Clash API\)/);
  assert.equal(intel.maxOrder(war()), 6);
  // A long batch is clipped, never over Discord's limits.
  const many = Array.from({ length: 40 }, (_, i) => ({ ...fresh[0], order: i + 10 }));
  const d = json(intel.feedEmbed(war(), many)).description;
  assert.ok(d.length <= 4096 && /…and 25 more/.test(d));
});

test('intel: matchup compares Town Halls and heroes and plans mirrors without sending anyone up', () => {
  const w = war('preparation', { clan: { ...war().clan, members: [
    { tag: '#A', name: 'Ann', townhallLevel: 16, mapPosition: 1 },
    { tag: '#B', name: 'Bob', townhallLevel: 13, mapPosition: 2 },
    { tag: '#C', name: 'Cid', townhallLevel: 14, mapPosition: 3 },
  ] } });
  const plan = intel.mirrorPlan(w);
  // Bob (TH13) faces a TH14 mirror: dips. Cid (TH14) keeps his TH14 mirror. Nobody TH13-or-lower is open for Bob.
  assert.deepEqual(plan.map((p) => [p.us.name, p.target.mapPosition, p.kind]), [['Ann', 1, 'mirror'], ['Bob', 2, 'up'], ['Cid', 3, 'mirror']]);
  const t = text(intel.matchupEmbed(w, { heroes: { '#A': 300, '#B': 200, '#C': 220, '#X': 310, '#Y': 250 } }));
  assert.match(t, /Matchup: Iron Wolves vs Night Raiders \(3v3\)/);
  assert.match(t, /Preparation day/);
  assert.match(t, /TH16×1 · TH14×1 · TH13×1/);
  assert.match(t, /0 we out-TH · 2 even · 1 they out-TH/);
  assert.match(t, /Heroes \(avg total levels per player\): Iron Wolves 240 · Night Raiders 280 · their heroes are ahead \(read 5 of 6 profiles\)/);
  assert.match(t, /#2 Bob \(TH13\) → #2 TH14 · ⚠️ TH up, no open base at their TH/);
  assert.match(t, /suggestions only/);
  // A dip: a TH15 whose mirror is a TH16 takes the best open base at or below TH15.
  const dip = intel.mirrorPlan({ clan: { members: [{ name: 'P', townhallLevel: 15, mapPosition: 1 }, { name: 'Q', townhallLevel: 15, mapPosition: 2 }] }, opponent: { members: [{ townhallLevel: 16, mapPosition: 1 }, { townhallLevel: 15, mapPosition: 2 }] } });
  assert.deepEqual(dip.map((p) => [p.target.mapPosition, p.kind]), [[1, 'up'], [2, 'mirror']]);
  const dip2 = intel.mirrorPlan({ clan: { members: [{ name: 'P', townhallLevel: 15, mapPosition: 1 }, { name: 'Q', townhallLevel: 14, mapPosition: 2 }] }, opponent: { members: [{ townhallLevel: 16, mapPosition: 1 }, { townhallLevel: 13, mapPosition: 2 }, { townhallLevel: 15, mapPosition: 3 }] } });
  assert.deepEqual(dip2.map((p) => [p.target.mapPosition, p.kind]), [[3, 'dip'], [2, 'mirror']]);
});

test('intel: end-of-war report names the result, MVPs, best defenses and missed attacks', () => {
  const t = text(intel.reportEmbed(war('warEnded')));
  assert.match(t, /🏆 Victory: Iron Wolves vs Night Raiders/);
  assert.match(t, /Attacks used: 4 of 6/);
  assert.match(t, /Triples: 2 by us · 1 by them/);
  assert.match(t, /🥇 \*\*Ann\*\*: 4 new ★ from 2 \(1 triple, avg 94%\)/);
  assert.match(t, /🥈 \*\*Bob\*\*: 2 new ★ from 2 \(1 triple, 1 up a TH, avg 80%\)/);
  assert.match(t, /Best defenses: 🛡️ #1 \*\*Ann\*\*: held 1 attack to 1★/);
  assert.match(t, /Missed attacks \(2\): • Cid: 2/);
  assert.match(t, /War Report/);
  assert.equal(intel.result({ clan: { stars: 5, destructionPercentage: 50 }, opponent: { stars: 5, destructionPercentage: 50 } }), 'tie');
  assert.equal(intel.result({ clan: { stars: 5, destructionPercentage: 49 }, opponent: { stars: 5, destructionPercentage: 50 } }), 'loss');
  assert.match(text(intel.reportEmbed(war('inWar'))), /War in progress[\s\S]*Still to attack \(2\)/);
});

// --- tracker -------------------------------------------------------------------------------------

function rig({ config = {}, coc = {}, now = () => T0 } = {}) {
  const dir = tmp();
  const posts = [];
  const sendTo = async (channelId, payload) => { posts.push({ channelId, title: json(payload.embeds[0]).title, payload }); };
  const cfg = { clanTag: '%232Q82LRL', reportChannelId: 'reports', feedChannelId: 'feed', warReports: true, ...config };
  const mk = () => createWarTracker({ config: cfg, coc: { player: async (t) => ({ tag: t, heroes: [{ level: 50, village: 'home' }, { level: 30, village: 'builderBase' }] }), ...coc }, sendTo, file: path.join(dir, 'war_tracker.json'), log: quiet, now });
  return { mk, posts, dir };
}

test('tracker: matchup once at prep, feed of new attacks only, report once, nothing repeated after a restart', async () => {
  const { mk, posts } = rig();
  let tr = mk();
  const prep = war('preparation', { clan: { ...war().clan, members: war().clan.members.map((m) => ({ ...m, attacks: [] })) }, opponent: { ...war().opponent, members: war().opponent.members.map((m) => ({ ...m, attacks: [] })) } });
  await tr.observe(prep);
  await tr.observe(prep);
  assert.deepEqual(posts.map((p) => p.title), ['⚔️ Matchup: Iron Wolves vs Night Raiders (3v3)']);
  // The headline (phone notification): event, timing and the action, without Discord formatting.
  assert.match(posts[0].payload.content, /^⚔️ New war vs Night Raiders \(3v3\): battle starts (in .+|now)\. Check your first hit and \/call it\.$/);
  assert.match(text(posts[0].payload.embeds[0]), /Heroes \(avg total levels per player\): Iron Wolves 50 · Night Raiders 50/); // builder base heroes ignored
  assert.deepEqual(posts[0].payload.allowedMentions, { parse: [] });

  // Battle day, first two attacks.
  const w1 = war(); w1.clan.members.forEach((m) => { m.attacks = (m.attacks || []).filter((a) => a.order <= 2); }); w1.opponent.members.forEach((m) => { m.attacks = []; });
  await tr.observe(w1);
  assert.equal(posts.at(-1).channelId, 'feed');
  assert.match(text(posts.at(-1).payload.embeds[0]), /Ann.*fresh hit[\s\S]*Bob.*fresh hit/);

  // Restart: a new tracker on the same file. The full war now has attacks 3-6: only those are posted.
  tr = mk();
  await tr.observe(war());
  const feed = text(posts.at(-1).payload.embeds[0]);
  assert.ok(!/Ann\*\* \(#1 TH16\) → #1 Xan/.test(feed), 'attack 1 is not posted again');
  assert.match(feed, /cleanup triple/);
  const before = posts.length;
  await tr.observe(war());
  assert.equal(posts.length, before, 'no new attacks, no card');

  await tr.observe(war('warEnded'));
  assert.equal(posts.at(-1).title, '🏆 Victory: Iron Wolves vs Night Raiders');
  await mk().observe(war('warEnded'));
  await tr.observe({ state: 'notInWar' });
  assert.equal(posts.filter((p) => /Victory/.test(p.title)).length, 1, 'one report, even after a restart');
});

test('tracker: a war first seen mid-battle starts the feed from now; alerts off posts nothing but keeps position', async () => {
  const { mk, posts } = rig({ now: () => T0 });
  const tr = mk();
  await tr.observe(war(), { post: false });
  await tr.observe(war());
  assert.equal(posts.length, 0, 'six hours into battle day: no matchup and no backlog');
  const w = war();
  w.clan.members[2].attacks = [atk('#C', '#Z', 3, 100, 7)];
  await tr.observe(w);
  assert.deepEqual(posts.map((p) => p.channelId), ['feed']);
  assert.match(text(posts[0].payload.embeds[0]), /Cid.*fresh triple/);
});

test('tracker: no feed channel = no feed; WAR_REPORTS off = no matchup or report', async () => {
  const a = rig({ config: { feedChannelId: '' } });
  const prep = war('preparation');
  await a.mk().observe(prep);
  const t1 = a.mk();
  await t1.observe(war());
  await t1.observe(war('warEnded'));
  assert.deepEqual(a.posts.map((p) => p.channelId), ['reports', 'reports']);
  const b = rig({ config: { warReports: false } });
  const t2 = b.mk();
  await t2.observe(prep); await t2.observe(war()); await t2.observe(war('warEnded'));
  assert.ok(b.posts.every((p) => p.channelId === 'feed'));
});

test('tracker: a CWL round that ended out of view is fetched again by war tag and reported', async () => {
  const ended = { ...war('warEnded', { endTime: cocTime(T0 - 60e3) }), clan: war().opponent, opponent: war().clan }; // raw API orientation: we are "opponent"
  const { mk, posts } = rig({ coc: { cwlWar: async (tag) => { assert.equal(tag, '#8QJ9CUV'); return ended; } } });
  const tr = mk();
  const round1 = { ...war(), isCwl: true, warTag: '#8QJ9CUV', startTime: cocTime(T0 - 10 * 60e3) };
  await tr.observe(round1);
  const round2 = { ...war('inWar'), isCwl: true, warTag: '#8QJ8CUV', startTime: cocTime(T0 + 60e3), clan: { ...war().clan, members: [] }, opponent: { ...war().opponent, members: [] } };
  await tr.observe(round2);
  const report = posts.find((p) => /Victory/.test(p.title));
  assert.ok(report, 'round 1 report posted when round 2 took over');
  assert.match(report.title, /Iron Wolves vs Night Raiders \(CWL\)/);
});

test('tracker: a failed post is retried next poll, and old ended wars are not reported', async () => {
  let fail = true;
  const posts = [];
  const dir = tmp();
  const tr = createWarTracker({ config: { clanTag: '%23X', reportChannelId: 'r', warReports: true }, coc: {}, file: path.join(dir, 't.json'), log: quiet, now: () => T0, readHeroes: false,
    sendTo: async (c, p) => { if (fail) throw new Error('Discord 500'); posts.push(p); } });
  await assert.rejects(tr.observe(war('preparation')));
  fail = false;
  await tr.observe(war('preparation'));
  assert.equal(posts.length, 1);
  const old = war('warEnded', { startTime: cocTime(T0 - 72 * 3600e3), endTime: cocTime(T0 - 48 * 3600e3) });
  await tr.observe(old);
  assert.equal(posts.length, 1, 'a war that ended two days ago gets no report on first sight');
});

// --- poller: CWL, alerts off, backoff ------------------------------------------------------------

test('poller: during CWL week the home clan\'s live league round is used for alerts, snapshot and tracker', async () => {
  const live = (name, j) => (name === 'clans_2Q82LRL_currentwar' ? { state: 'notInWar' } : name === 'clanwarleagues_wars_8QJ9CUV' ? { ...j, state: 'inWar' } : j);
  const fetchImpl = fixtureFetch({ now: () => T0, mutate: live });
  const coc = createClient({ token: 'x', clanTag: '%232Q82LRL', fetchImpl, now: () => T0, sleep: async () => {}, minIntervalMs: 0 });
  const w = await homeWar(coc, '%232Q82LRL');
  assert.equal(w.isCwl, true);
  assert.equal(w.warTag, '#8QJ9CUV');
  assert.equal(w.clan.name, 'Iron Wolves');
  // Not in CWL either: the plain notInWar answer comes back.
  const none = createClient({ token: 'x', clanTag: '%232Q82LRL', fetchImpl: fixtureFetch({ now: () => T0, mutate: (n, j) => (n === 'clans_2Q82LRL_currentwar' ? { state: 'notInWar' } : j), fail: { clans_2Q82LRL_currentwar_leaguegroup: { status: 404 } } }), now: () => T0, sleep: async () => {}, minIntervalMs: 0 });
  assert.equal((await homeWar(none, '%232Q82LRL')).state, 'notInWar');
});

test('poller: alerts off still polls (status stays true) but posts nothing; backoff after repeated outages', async () => {
  let clock = T0;
  let calls = 0;
  let mode = 'ok';
  const sent = [];
  const observed = [];
  const state = { alertsEnabled: false };
  const poll = createWarPoller({
    config: { cocToken: 's', clanTag: '%23A', alertsChannelId: 'a', alertMinutes: [720], pollSeconds: 180 }, state,
    sendTo: async (c, p) => sent.push(p), saveSnapshot: () => {}, log: quiet, now: () => clock,
    tracker: { observe: async (w, o) => observed.push(o.post) },
    coc: { currentWar: async () => { calls += 1; if (mode === 'down') throw Object.assign(new Error('Clash API unreachable'), { status: -1 }); return war('inWar', { endTime: cocTime(clock + 60 * 60e3) }); } },
  });
  await poll();
  assert.equal(calls, 1);
  assert.equal(state.lastPoll.ok, true);
  assert.deepEqual([sent.length, observed], [0, [false]]);
  state.alertsEnabled = true;
  await poll();
  assert.equal(sent.length, 1, 'alerts back on: the due alert is posted');

  mode = 'down';
  await poll(); // first failure: no backoff yet
  assert.equal(poll.outage(), true);
  await poll(); // second: backoff of 2 polls
  assert.equal(calls, 4);
  await poll();
  assert.equal(calls, 4, 'skipped while backing off');
  clock += 6 * 60e3 + 1;
  await poll();
  assert.equal(calls, 5);
  assert.ok(poll.backoff().resumeAt - clock <= 15 * 60e3, 'never more than 15 minutes');
  mode = 'ok';
  clock += 16 * 60e3;
  await poll();
  assert.deepEqual([poll.outage(), poll.backoff().streak], [false, 0]);
});

// --- raid weekend summary ------------------------------------------------------------------------

test('raids: the ended-weekend card lists unused attacks and members who never raided', () => {
  const season = { state: 'ended', endTime: cocTime(T0 - 3600e3), capitalTotalLoot: 1000, raidsCompleted: 2, totalAttacks: 11, enemyDistrictsDestroyed: 9,
    members: [{ tag: '#A', name: 'Ann', attacks: 6, attackLimit: 5, bonusAttackLimit: 1, capitalResourcesLooted: 600 }, { tag: '#B', name: 'Bob', attacks: 3, attackLimit: 5, bonusAttackLimit: 0, capitalResourcesLooted: 400 }] };
  const t = text(raidSummary({ season, clanName: 'Iron Wolves', clanMembers: [{ tag: '#A', name: 'Ann' }, { tag: '#B', name: 'Bob' }, { tag: '#C', name: 'Cid' }], now: T0 }));
  assert.match(t, /Attacks left unused \(1\): • Bob: 2 unused/);
  assert.match(t, /Did not raid \(1\): Cid/);
  assert.match(t, /member list as of today/);
  assert.ok(!/Still have attacks/.test(t));
});

test('app: the raid weekend summary is posted once on Monday after the weekend, to the report channel', async () => {
  const dataDir = tmp();
  const monday = Date.UTC(2026, 11, 7, 9, 0, 0); // Monday 09:00 UTC
  let clock = monday;
  const fetchImpl = fixtureFetch({ now: () => monday, mutate: (name, j) => (name === 'clans_2Q82LRL_capitalraidseasons' ? { items: [{ ...j.items[0], state: 'ended', startTime: cocTime(monday - 74 * 3600e3), endTime: cocTime(monday - 2 * 3600e3) }] } : j) });
  const discord = fakeDiscord();
  const config = { cocToken: 'x', clanTag: '%232Q82LRL', alertsChannelId: 'alerts', reportChannelId: 'reports', warReports: true, pollSeconds: 180, alertMinutes: [30], ownerIds: [], gamesSchedule: {}, dataDir };
  const mk = () => createApp({ config, sendTo: discord.sendTo, sendDM: discord.sendDM, log: quiet, now: () => clock, coc: createClient({ token: 'x', clanTag: config.clanTag, fetchImpl, now: () => clock, sleep: async () => {}, minIntervalMs: 0 }) });
  let app = mk();
  assert.equal(await app.raidWeekendReport(), 1);
  clock += 31 * 60e3;
  assert.equal(await app.raidWeekendReport(), 0);
  await app.stop();
  app = mk(); // restart
  assert.equal(await app.raidWeekendReport(), 0, 'not again after a restart');
  const raid = discord.posts.filter((p) => /Raid weekend/.test(json(p.payload.embeds[0]).title));
  assert.equal(raid.length, 1);
  assert.equal(raid[0].channelId, 'reports');
  await app.stop();
  // Saturday: never checked.
  clock = Date.UTC(2026, 11, 5, 12);
  assert.equal(await mk().raidWeekendReport(), 0);
});

// --- health and memory bounds --------------------------------------------------------------------

test('health: stale heartbeat, Discord down past the grace period, and API outage reporting', () => {
  const dir = tmp();
  assert.match(checkHealth(dir, { maxAgeSeconds: 600 }).reason, /no heartbeat/);
  writeHeartbeat(dir, T0, { gateway: { up: true, downSince: null }, api: 'ok' });
  const ok = checkHealth(dir, { maxAgeSeconds: 600, now: T0 + 1000 });
  assert.deepEqual([ok.ok, ok.gateway, ok.api], [true, 'up', 'ok']);
  assert.equal(typeof ok.heapMb, 'number');
  assert.equal(checkHealth(dir, { maxAgeSeconds: 600, now: T0 + 601e3 }).ok, false);
  writeHeartbeat(dir, T0, { gateway: { up: false, downSince: T0 - 5 * 60e3 }, api: 'down' });
  const shortDrop = checkHealth(dir, { maxAgeSeconds: 600, now: T0 });
  assert.deepEqual([shortDrop.ok, shortDrop.api], [true, 'down'], 'a short reconnect and an API outage are not a reason to restart');
  writeHeartbeat(dir, T0, { gateway: { up: false, downSince: T0 - 11 * 60e3 } });
  const long = checkHealth(dir, { maxAgeSeconds: 600, now: T0 });
  assert.equal(long.ok, false);
  assert.match(long.reason, /Discord connection down/);
  assert.ok(!fs.readdirSync(dir).some((f) => f.endsWith('.tmp')));
});

test('app: the heartbeat records the gateway state handed in by index.js', async () => {
  const dataDir = tmp();
  let up = false;
  const app = createApp({ config: { cocToken: '', clanTag: '', ownerIds: [], gamesSchedule: {}, alertMinutes: [], pollSeconds: 180, dataDir }, coc: {}, sendTo: async () => {}, sendDM: async () => {}, gateway: () => up, log: quiet, now: () => T0 });
  await app.tick();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'heartbeat.json'), 'utf8')).gateway.up, false);
  up = true;
  await app.tick();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'heartbeat.json'), 'utf8')).gateway, { up: true, downSince: null });
  await app.stop();
});

test('coc: the response cache stays bounded', async () => {
  let clock = T0;
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ x: 1 }), headers: { get: () => null } });
  const c = createClient({ token: 'x', fetchImpl, now: () => clock, sleep: async () => {}, minIntervalMs: 0 });
  for (let i = 0; i < 450; i += 1) { await c.player(`#2PP${'0289PYLQGRJCUV'[i % 14]}${'0289PYLQGRJCUV'[Math.floor(i / 14) % 14]}${'0289PYLQGRJCUV'[Math.floor(i / 196) % 14]}`); clock += 1000; }
  assert.ok(c.cacheSize() <= 200, `cache size ${c.cacheSize()}`);
});

test('runtime: the gateway watchdog restarts only after a long continuous outage, once', () => {
  const { createWatchdog } = require('../src/runtime');
  let clock = T0;
  let up = true;
  const stuck = [];
  const w = createWatchdog({ isUp: () => up, onStuck: (ms) => stuck.push(ms), limitMs: 15 * 60e3, now: () => clock });
  up = false; w.check();
  clock += 10 * 60e3; w.check();
  up = true; w.check(); // a short drop resets the clock
  up = false; clock += 60e3; w.check();
  clock += 14 * 60e3; w.check();
  assert.equal(stuck.length, 0);
  clock += 60e3; assert.equal(w.check(), true);
  clock += 60e3; w.check();
  assert.deepEqual(stuck, [15 * 60e3], 'fires once');
  const throwing = createWatchdog({ isUp: () => { throw new Error('x'); }, onStuck: () => stuck.push('t'), limitMs: 0, now: () => clock });
  assert.equal(throwing.check(), true);
});

test('poller and reminders: a finished league week is not walked round by round every poll', async () => {
  const { liveWar } = require('../src/reminders');
  let wars = 0;
  const coc = {
    currentWar: async () => ({ state: 'notInWar' }), clanWar: async () => ({ state: 'notInWar' }),
    leagueGroup: async () => ({ state: 'ended', rounds: [{ warTags: ['#8QJ9CUV'] }] }),
    cwlWar: async () => { wars += 1; return { state: 'warEnded', clan: { tag: '#2Q82LRL' }, opponent: {} }; },
  };
  assert.equal((await homeWar(coc, '%232Q82LRL')).state, 'notInWar');
  assert.equal(await liveWar(coc, '#2Q82LRL'), null);
  assert.equal(wars, 0);
});

test('tracker: a report channel that refuses posts never blocks the live feed', async () => {
  const posts = [];
  const dir = tmp();
  const tr = createWarTracker({ config: { clanTag: '%232Q82LRL', reportChannelId: 'reports', feedChannelId: 'feed', warReports: true }, coc: {}, file: path.join(dir, 't.json'), log: quiet, now: () => T0, readHeroes: false,
    sendTo: async (c, p) => { if (c === 'reports') throw new Error('Missing Access'); posts.push(c); } });
  const prep = war('preparation', { clan: { ...war().clan, members: war().clan.members.map((m) => ({ ...m, attacks: [] })) }, opponent: { ...war().opponent, members: war().opponent.members.map((m) => ({ ...m, attacks: [] })) } });
  await assert.rejects(tr.observe(prep)); // the matchup failed: reported to the poller, retried next poll
  // Six hours into battle day the matchup is stale and dropped (no "plan your first hit" by then);
  // the attacks still reach the feed channel.
  await tr.observe(war());
  assert.deepEqual(posts, ['feed'], 'the attacks still reach the feed channel');
  await tr.observe(war());
  assert.deepEqual(posts, ['feed'], 'and are not posted twice');
});

// --- review findings 12-08 -----------------------------------------------------------------------

test('poller: a private war log 403 is not an API outage; a refused key or IP is', async () => {
  // The real client turns each body into an ApiError, as the Clash API sends them.
  const bodies = {
    private: { reason: 'accessDenied', message: 'Access denied, either because of missing/incorrect credentials or used API token does not grant access to the requested resource.' },
    badKey: { reason: 'accessDenied', message: 'Invalid authorization' },
    badIp: { reason: 'accessDenied.invalidIp', message: 'Invalid authorization: API key does not allow access from IP 203.0.113.9' },
  };
  for (const [kind, body] of Object.entries(bodies)) {
    const fetchImpl = async () => ({ ok: false, status: 403, headers: { get: () => null }, text: async () => JSON.stringify(body) });
    const coc = createClient({ token: 'x', clanTag: '%23A', fetchImpl, now: () => T0, sleep: async () => {}, minIntervalMs: 0 });
    const state = { alertsEnabled: true };
    const poll = createWarPoller({ config: { cocToken: 's', clanTag: '%23A', alertMinutes: [30] }, state, sendTo: async () => {}, saveSnapshot: () => {}, log: quiet, now: () => T0, coc });
    await poll();
    assert.deepEqual([state.lastPoll.ok, state.lastPoll.error], [false, 'HTTP 403'], kind);
    assert.equal(poll.outage(), kind !== 'private', `${kind}: outage() decides whether reminders, boards and raids run`);
  }
});

test('tracker: a war that drops out of view long before its end still gets its end-of-war report', async () => {
  let clock = T0;
  const { mk, posts } = rig({ now: () => clock });
  const tr = mk();
  await tr.observe(war()); // battle day, ends T0 + 18 h
  // The API briefly shows no war (glitch, war log flipped private, restart of the game's war service).
  clock += 5 * 60e3;
  await tr.observe({ state: 'notInWar' });
  assert.equal(posts.filter((p) => p.channelId === 'reports').length, 0, 'no report for a war that is still running');
  // It comes back and ends normally.
  clock += 5 * 60e3;
  await tr.observe(war());
  clock = T0 + 18 * 3600e3 + 60e3;
  await tr.observe(war('warEnded'));
  const reports = posts.filter((p) => /Victory/.test(p.title));
  assert.equal(reports.length, 1, 'the end-of-war report is posted once');
});

test('tracker: a war that vanished for good before its end is reported once it has ended (last data, not final)', async () => {
  let clock = T0;
  const { mk, posts } = rig({ now: () => clock });
  const tr = mk();
  await tr.observe(war());
  clock += 60 * 60e3;
  await tr.observe({ state: 'notInWar' });
  clock += 6 * 3600e3;
  await tr.observe({ state: 'notInWar' });
  assert.equal(posts.length, 0, 'still running: nothing yet');
  clock = T0 + 18 * 3600e3 + 3 * 60e3;
  await tr.observe({ state: 'notInWar' });
  await tr.observe({ state: 'notInWar' });
  assert.equal(posts.filter((p) => p.channelId === 'reports').length, 1, 'reported once after its end time');
});

test('tracker: a war that drops out of view on preparation day still gets its end-of-war report', async () => {
  let clock = T0 - 10 * 3600e3; // preparation day: battle starts T0 - 6 h, ends T0 + 18 h
  const { mk, posts } = rig({ now: () => clock });
  const tr = mk();
  await tr.observe(war('preparation'));
  // One poll answers notInWar (or, in a league week, shows another round), then the war is back.
  clock += 5 * 60e3;
  await tr.observe({ state: 'notInWar' });
  clock += 5 * 60e3;
  await tr.observe(war('preparation'));
  clock = T0;
  await tr.observe(war());
  clock = T0 + 18 * 3600e3 + 60e3;
  await tr.observe(war('warEnded'));
  assert.equal(posts.filter((p) => /Victory/.test(p.title)).length, 1, 'the end-of-war report is posted once');
});

test('tracker: a war only ever seen on preparation day is closed without a report once its end time has passed', async () => {
  let clock = T0 - 10 * 3600e3;
  const { mk, posts } = rig({ now: () => clock });
  const tr = mk();
  await tr.observe(war('preparation'));
  const before = posts.length; // the matchup card
  clock += 60 * 60e3;
  await tr.observe({ state: 'notInWar' });
  assert.equal(Object.values(tr.wars)[0].reported, false, 'still waiting for it to come back');
  clock = T0 + 18 * 3600e3 + 3 * 60e3;
  await tr.observe({ state: 'notInWar' });
  await tr.observe({ state: 'notInWar' });
  assert.equal(Object.values(tr.wars)[0].reported, true, 'closed after its end time');
  assert.equal(posts.length, before, 'and nothing was posted: there is no battle data to report');
});
