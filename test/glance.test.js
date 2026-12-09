// Readable at a glance: every message's first line says what happened, when and what to do; every
// rendered card fits Discord's limits (also for a full 50v50 war with long names); and the small
// reliability fixes behind them (nothing after its moment, owner notices, outage backoff).
// Fixtures and fakes only: nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { createWarPoller } = require('../src/poller');
const { createNotices } = require('../src/notices');
const war = require('../src/war');
const intel = require('../src/intel');
const { raidSummary, raidHeadline } = require('../src/raids');
const { leagueEmbed } = require('../src/league');
const { overLimits, span, when, LIMITS } = require('../src/style');
const { fixtureFetch, fakeInteraction, loadFixture, cocTime } = require('./helpers/fakes');

const SAT = Date.UTC(2026, 11, 5, 12);
const OWNER = '545066022655229955';
const quiet = { warn() {}, error() {}, log() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-glance-'));
const json = (e) => (e.toJSON ? e.toJSON() : e);

// A worst case: 50v50, 2 attacks each, 15-character names, every attack made.
function bigWar(state = 'inWar') {
  const name = (s, i) => `${s}${String(i).padStart(2, '0')}`.padEnd(15, 'x');
  const side = (prefix, tagBase) => Array.from({ length: 50 }, (_, i) => ({ tag: `#${tagBase}${i}`, name: name(prefix, i), townhallLevel: 17 - (i % 6), mapPosition: i + 1 }));
  const us = side('Ourmember', 'U'), them = side('Theirmember', 'T');
  let order = 0;
  us.forEach((m, i) => { m.attacks = [0, 1].map((k) => ({ attackerTag: m.tag, defenderTag: them[(i + k) % 50].tag, stars: (i + k) % 4, destructionPercentage: 40 + ((i * 7 + k) % 60), order: ++order })); });
  them.forEach((m, i) => { m.attacks = i % 3 ? [] : [{ attackerTag: m.tag, defenderTag: us[i].tag, stars: 2, destructionPercentage: 70, order: ++order }]; });
  return { state, teamSize: 50, attacksPerMember: 2, startTime: cocTime(SAT - 20 * 3600e3), endTime: cocTime(SAT + 4 * 3600e3), clan: { tag: '#2Q82LRL', name: 'A Very Long Clan', stars: 120, destructionPercentage: 81.2, members: us }, opponent: { tag: '#9VUCJ02', name: 'Another Long Clan', stars: 99, destructionPercentage: 70.4, members: them } };
}

test('limits: every card the bot renders from the fixtures, and a full 50v50 war, fits Discord', async () => {
  const config = { cocToken: 'k', clanTag: '%232Q82LRL', alertsChannelId: '111111111111111111', alertMinutes: [720, 120, 30], pollSeconds: 180, ownerIds: [OWNER], gamesSchedule: {}, commandsChannelId: '', dataDir: tmp() };
  const posts = [];
  const coc = createClient({ token: 'k', clanTag: config.clanTag, fetchImpl: fixtureFetch({ now: () => SAT }), minIntervalMs: 0, now: () => SAT });
  const app = createApp({ config, coc, now: () => SAT, log: quiet, sendTo: async (c, p) => { posts.push(p); return { id: 'm' }; }, sendDM: async () => {}, editMessage: async () => {} });
  await app.tick();
  await app.handle(fakeInteraction('link', { tag: '#2PP0JC8' }, { userId: OWNER }));
  const payloads = [...posts];
  for (const [name, opts, sub] of [['help', {}], ['status', {}], ['me', {}], ['player', { tag: '#2PP0JC8' }], ['mywar', {}], ['cwl', {}], ['warroom', {}], ['league', {}], ['raids', {}], ['games', {}], ['donations', {}], ['calls', {}], ['war', {}, 'status'], ['war', {}, 'stats'], ['war', {}, 'matchup'], ['war', {}, 'report']]) {
    const i = fakeInteraction(name, opts, { userId: OWNER, sub: sub ?? null });
    await app.handle(i);
    payloads.push(...i.replies.map((r) => (typeof r === 'string' ? { content: r } : r)));
  }
  for (const kind of app.boards.KINDS) payloads.push(await app.boards.render(kind));
  await app.stop();

  const w = loadFixture('clans_2Q82LRL_currentwar', SAT);
  const big = bigWar();
  for (const x of [w, big]) {
    const all = intel.newAttacksSince(x, 0);
    payloads.push(
      { content: war.alertHeadline(x, SAT), embeds: [war.alertEmbed(x, { now: SAT })] },
      { embeds: [war.warStatusEmbed(x)] },
      { embeds: [war.warStatsEmbed(x)] }, { embeds: [war.warRoomEmbed(x)] }, { embeds: [war.warRoomEmbed({ ...x, state: 'warEnded' })] },
      { content: intel.matchupHeadline({ ...x, state: 'preparation' }, SAT), embeds: [intel.matchupEmbed({ ...x, state: 'preparation' })] },
      { content: intel.feedHeadline(x, all), embeds: [intel.feedEmbed(x, all)] },
      { content: intel.reportHeadline({ ...x, state: 'warEnded' }), embeds: [intel.reportEmbed({ ...x, state: 'warEnded' })] },
    );
  }
  const season = loadFixture('clans_2Q82LRL_capitalraidseasons', SAT).items[0];
  const bigMembers = Array.from({ length: 50 }, (_, i) => ({ tag: `#M${i}`, name: `Raidmember${i}`.padEnd(15, 'x') }));
  const bigSeason = { ...season, state: 'ended', members: bigMembers.slice(0, 40).map((m) => ({ ...m, attacks: 3, attackLimit: 5, bonusAttackLimit: 1, capitalResourcesLooted: 12345 })) };
  payloads.push({ content: raidHeadline({ season: bigSeason, clanMembers: bigMembers }), embeds: [raidSummary({ season: bigSeason, clanName: 'A Very Long Clan', clanMembers: bigMembers, now: SAT })] });
  payloads.push({ embeds: [raidSummary({ season: { ...bigSeason, state: 'ongoing' }, clanName: 'A Very Long Clan', playerTag: '#M1', clanMembers: bigMembers, now: SAT })] });
  const group = { season: '2026-12', clans: Array.from({ length: 8 }, (_, i) => ({ tag: `#C${i}`, name: `League Clan Number ${i}` })) };
  payloads.push({ embeds: [leagueEmbed({ group, wars: [{ round: 1, war: { ...big, clan: { ...big.clan, tag: '#C0' } } }], clanTag: '#C0' })] });

  assert.ok(payloads.length >= 40, `only ${payloads.length} payloads checked`);
  for (const p of payloads) assert.deepEqual(overLimits(p), [], JSON.stringify(p).slice(0, 300));
  // The checker itself catches what Discord would refuse.
  assert.deepEqual(overLimits({ embeds: [{ title: 'x'.repeat(LIMITS.title + 1), fields: [{ name: 'a', value: '' }] }] }), ['embed 0 title 257 > 256', 'embed 0 field 0 is empty']);
});

test('headlines: the first line of every post names the event, the time and the action, in plain text', () => {
  const w = loadFixture('clans_2Q82LRL_currentwar', SAT); // ends in 100 minutes
  assert.equal(war.alertHeadline(w, SAT), '🚨 War vs Night Raiders ends in 1h 40m: 4 attacks left (3 members). Attack now.');
  assert.equal(war.alertHeadline({ ...w, isCwl: true }, SAT), '🚨 CWL round vs Night Raiders ends in 1h 40m: 4 attacks left (3 members). Attack now.');
  const prep = { ...w, state: 'preparation', startTime: cocTime(SAT + 20 * 3600e3) };
  assert.equal(intel.matchupHeadline(prep, SAT), '⚔️ New war vs Night Raiders (5v5): battle starts in 20h. Check your first hit and /call it.');
  assert.equal(intel.reportHeadline({ ...w, state: 'warEnded' }), '🏆 Victory vs Night Raiders: 11★ to 9★, 78% to 70%. 4 attacks missed.');
  const one = intel.newAttacksSince(w, 5);
  assert.equal(intel.feedHeadline(w, one), '⚔️ Gimli 1★ 55% on #4 (cleanup, no new stars) · score 11★ to 9★');
  const season = { ...loadFixture('clans_2Q82LRL_capitalraidseasons', SAT).items[0], state: 'ended' };
  assert.equal(raidHeadline({ season, clanMembers: loadFixture('clans_2Q82LRL', SAT).memberList }), '🏰 Raid weekend over: 612,400 capital gold looted, 4 of 5 members raided. 2 attacks left unused.');
  // No markdown, mention or Discord timestamp in a headline: a lock screen may show it raw.
  for (const h of [war.alertHeadline(w, SAT), intel.matchupHeadline(prep, SAT), intel.reportHeadline(w), intel.feedHeadline(w, one)]) assert.doesNotMatch(h, /\*\*|<t:|<@|@everyone|\n/);
});

test('style: durations read naturally and times are Discord timestamps (each member sees their own time zone)', () => {
  assert.deepEqual([span(0), span(28), span(60), span(100), span(720), span(-5)], ['0m', '28m', '1h', '1h 40m', '12h', '0m']);
  assert.equal(when(1796478000000), '<t:1796478000:t> (<t:1796478000:R>)');
});

test('war: no alert once the war is over by the clock, even if the API still says inWar', () => {
  const w = { ...loadFixture('clans_2Q82LRL_currentwar', SAT), endTime: cocTime(SAT - 60e3) };
  const fired = new Set();
  assert.deepEqual(war.dueThresholds({ war: w, clanTag: '%23X', thresholds: [720, 120, 30], fired, now: SAT }), []);
  assert.equal(fired.size, 0, 'nothing marked as sent either');
});

test('war status: no war says so and what happens next, not "0 remaining, everyone attacked"', () => {
  const e = json(war.warStatusEmbed({ state: 'notInWar', clan: { name: 'Iron Wolves' } }));
  assert.match(e.description, /No war right now\.\*\* When the next war or CWL round starts/);
  assert.equal(e.fields?.length ?? 0, 0);
  const live = json(war.warStatusEmbed(loadFixture('clans_2Q82LRL_currentwar', SAT)));
  assert.match(live.description, /^\*\*Battle day\.\*\* Ends <t:\d+:t> \(<t:\d+:R>\)\.\n\*\*Do now:\*\* use your attacks/);
});

test('/mywar: a war that is over says so, never "ends in -1h -5m"', async () => {
  const config = { cocToken: 'k', clanTag: '', alertMinutes: [], pollSeconds: 180, ownerIds: [], gamesSchedule: {}, commandsChannelId: '', dataDir: tmp() };
  const fetchImpl = fixtureFetch({ now: () => SAT - 3 * 3600e3 }); // the fixture war ended an hour before SAT
  const coc = createClient({ token: 'k', fetchImpl, minIntervalMs: 0, now: () => SAT });
  const app = createApp({ config, coc, now: () => SAT, log: quiet, sendTo: async () => ({}), sendDM: async () => {} });
  await app.handle(fakeInteraction('link', { tag: '#2PP0JC8' }, { userId: OWNER }));
  const i = fakeInteraction('mywar', {}, { userId: OWNER });
  await app.handle(i);
  assert.match(i.text, /in war vs \*\*Night Raiders\*\* \(war over\)/);
  assert.doesNotMatch(i.text, /ends in -/);
  await app.stop();
});

test('poller: a rate limit that outlasts the retries pauses the other jobs; backoff is capped near the war end', async () => {
  let t = SAT;
  const endSoon = { state: 'inWar', startTime: cocTime(SAT - 22 * 3600e3), endTime: cocTime(SAT + 2 * 3600e3), clan: { members: [] } };
  let fail = null;
  const poll = createWarPoller({
    config: { cocToken: 'k', clanTag: '%23A', alertMinutes: [], pollSeconds: 180 },
    coc: { currentWar: async () => { if (fail) throw Object.assign(new Error(`Clash API ${fail}`), { status: fail }); return endSoon; } },
    state: { alertsEnabled: true }, sendTo: async () => {}, saveSnapshot: () => {}, log: quiet, now: () => t,
  });
  await poll(); // sees the war: it ends in 2 hours
  fail = 429;
  for (let i = 0; i < 6; i += 1) { await poll(); t += 180e3; }
  assert.equal(poll.outage(), true, '429 after the retries = the API is unusable for now');
  assert.ok(poll.backoff().resumeAt - t <= 2 * 180e3, `near the end the wait is at most two polls, not ${(poll.backoff().resumeAt - t) / 60e3} min`);
  assert.equal(poll.trouble().kind, 'busy');
  fail = null; t = poll.backoff().resumeAt;
  await poll();
  assert.equal(poll.outage(), false);
  assert.equal(poll.trouble(), null);
});

test('notices: told once per problem, retried when the DM fails, quiet with no owner, and "fixed" only after a good poll', async () => {
  const settings = {};
  const dms = [];
  let dmDown = true;
  let t = 0;
  const n = createNotices({ ownerIds: () => [OWNER], sendDM: async (id, text) => { if (dmDown) throw new Error('Discord down'); dms.push(text); }, settings, saveSettings: (p) => Object.assign(settings, p), log: quiet, now: () => t });
  const key = { kind: 'key', since: 0 };
  t = 5 * 60e3; await n.fromPoll(key);
  assert.equal(dms.length, 0, 'not after 5 minutes');
  t = 11 * 60e3; await n.fromPoll(key);
  assert.equal(dms.length, 0, 'DM failed: not marked as told');
  dmDown = false;
  t = 14 * 60e3; await n.fromPoll(key);
  await n.fromPoll(key);
  assert.equal(dms.length, 1);
  assert.match(dms[0], /refused the bot's key for 14 minutes/);
  await n.fromPoll({ kind: 'maintenance', since: t }); // maintenance proves nothing about the key
  assert.equal(dms.length, 1);
  await n.fromPoll(null);
  await n.fromPoll(null);
  assert.equal(dms.length, 2);
  assert.match(dms[1], /accepts the key again/);

  const warnings = [];
  const none = createNotices({ ownerIds: () => [], sendDM: async () => { throw new Error('never'); }, settings: {}, saveSettings: () => {}, log: { warn: (m) => warnings.push(m) }, now: () => 60 * 60e3 });
  await none.fromPoll({ kind: 'private', since: 0 });
  await none.fromPoll({ kind: 'private', since: 0 });
  assert.equal(warnings.filter((w) => /No bot owner to tell/.test(w)).length, 1);
});
