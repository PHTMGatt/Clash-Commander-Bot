// Player companion: stubs only. Nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { normalizeTag, displayTag } = require('../src/tags');
const { createLinks } = require('../src/links');
const { snapshotOf, progressSince, myWarLine, playerEmbed } = require('../src/player');
const { clanCwlWars, cwlSummary } = require('../src/cwl');
const { createReminders } = require('../src/reminders');
const { handleCompanion } = require('../src/companion');
const { definitions } = require('../src/commands');
const { writeHeartbeat, checkHealth } = require('../src/health');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
const cocTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');
const ME = '#2PP0JC8';

const player = (over = {}) => ({
  tag: ME, name: 'Bryen', townHallLevel: 16, trophies: 5100, bestTrophies: 5600, warStars: 900, warPreference: 'in',
  clan: { tag: '#BLACKD', name: 'Black Death' }, role: 'member',
  heroes: [{ name: 'Barbarian King', level: 90, maxLevel: 100, village: 'home' }, { name: 'Battle Machine', level: 30, maxLevel: 35, village: 'builderBase' }],
  troops: [{ name: 'Dragon', level: 10, village: 'home' }], spells: [{ name: 'Rage Spell', level: 6, village: 'home' }], heroEquipment: [{ name: 'Giant Gauntlet', level: 18 }],
  ...over,
});
const war = (minutesLeft, attacks = [], over = {}) => ({
  state: 'inWar', attacksPerMember: 2, startTime: cocTime(Date.now() - 20 * 3600e3), endTime: cocTime(Date.now() + minutesLeft * 60e3),
  clan: { tag: '#BLACKD', name: 'Black Death', stars: 30, members: [{ tag: ME, name: 'Bryen', mapPosition: 4, attacks }] },
  opponent: { tag: '#OPP', name: 'Rivals', stars: 28, members: [] }, ...over,
});

test('tags: accept #, %23, lowercase and O-for-0; reject junk', () => {
  assert.equal(normalizeTag('#2pp0jc8'), '%232PP0JC8');
  assert.equal(displayTag('%232PPOJC8'), '#2PP0JC8');
  assert.throws(() => normalizeTag('hello!'), /not a valid/);
});

test('links: link, verify flag kept, max 5, unlink, reminders list, snapshot swap; file has no secrets', () => {
  const dir = tmp();
  const f = path.join(dir, 'links.json');
  const l = createLinks(f);
  l.link('u1', '#2pp0jc8', { verified: true });
  l.link('u1', ME); // relink keeps verified
  assert.equal(l.account('u1', ME).verified, true);
  for (const t of ['#Q00', '#Q22', '#Q88', '#Q99']) l.link('u1', t);
  assert.throws(() => l.link('u1', '#QQQ'), /up to 5/);
  assert.throws(() => createLinks(path.join(dir, 'x.json')).setRemind('nobody', true), /Link an account/);
  l.setRemind('u1', true);
  assert.deepEqual(l.reminderUsers()[0].tags.length, 5);
  assert.equal(l.swapSnapshot('u1', ME, { th: 15 }), null);
  assert.deepEqual(l.swapSnapshot('u1', ME, { th: 16 }), { th: 15 });
  assert.equal(createLinks(f).tags('u1').length, 5); // persisted
  assert.equal(l.unlink('u1', ME), true);
  assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /token/i);
});

test('progress: lists upgrades and unlocks since the last snapshot, home village only', () => {
  const a = snapshotOf(player());
  const b = snapshotOf(player({ townHallLevel: 17, heroes: [{ name: 'Barbarian King', level: 92, maxLevel: 100, village: 'home' }, { name: 'Minion Prince', level: 1, maxLevel: 90, village: 'home' }] }));
  assert.equal(progressSince(null, a), null);
  assert.deepEqual(progressSince(a, b), ['Town Hall 16 → 17', 'Barbarian King 90 → 92', 'Minion Prince: unlocked (level 1)']);
  assert.equal(a.heroes['Battle Machine'], undefined);
});

test('mywar: attacks left, stars, time; not in lineup', () => {
  const w = war(90, [{ stars: 3, destructionPercentage: 100 }]);
  const me = myWarLine(w, ME);
  assert.deepEqual([me.left, me.stars, me.destruction, me.mapPosition], [1, 3, 100, 4]);
  assert.ok(me.minutesLeft >= 89 && me.minutesLeft <= 90);
  assert.deepEqual(myWarLine(w, '#OTHER'), { inWar: false });
  assert.equal(myWarLine({ state: 'notInWar' }, ME), null);
  assert.match(JSON.stringify(playerEmbed(player()).toJSON()), /Black Death/);
});

test('cwl: finds our war each round (either side) and sums the player', async () => {
  const wars = {
    '#W1': { state: 'warEnded', clan: { tag: '#X', name: 'X', stars: 1 }, opponent: { tag: '#Y', name: 'Y', stars: 2 } },
    '#W2': { state: 'warEnded', clan: { tag: '#OPP', name: 'Rivals', stars: 20, destructionPercentage: 80 }, opponent: { tag: '#BLACKD', name: 'Black Death', stars: 25, destructionPercentage: 90, members: [{ tag: ME, attacks: [{ stars: 2, destructionPercentage: 88 }] }] } },
    '#W3': { state: 'inWar', clan: { tag: '#BLACKD', name: 'Black Death', members: [{ tag: ME, attacks: [] }] }, opponent: { tag: '#Z', name: 'Z' } },
  };
  const coc = { cwlWar: async (t) => wars[t] };
  const group = { season: '2026-12', clans: [{ tag: '#BLACKD', name: 'Black Death' }], rounds: [{ warTags: ['#W1', '#W2'] }, { warTags: ['#W3'] }, { warTags: ['#0'] }] };
  const got = await clanCwlWars({ coc, group, clanTag: '#BLACKD' });
  assert.equal(got.length, 2);
  assert.equal(got[0].clan.tag, '#BLACKD'); // flipped to our side
  const e = cwlSummary({ group, wars: got, clanTag: '#BLACKD', playerTag: ME }).toJSON();
  assert.match(e.description, /R1 vs Rivals \(W\): ★★☆ 88%/);
  assert.match(e.description, /R2 vs Z \(live\): attack left/);
  assert.equal(e.fields[0].value, '2 from 1 attack');
});

function reminderRig({ w, failDm = false, clanWar } = {}) {
  const dms = [];
  const fired = new Set();
  const links = { reminderUsers: () => [{ id: 'u1', tags: [ME] }] };
  const coc = {
    player: async () => player(),
    clanWar: clanWar || (async () => w),
    leagueGroup: async () => { throw Object.assign(new Error('nf'), { status: 404 }); },
  };
  let fail = failDm;
  const remind = createReminders({ coc, links, fired, thresholds: [120, 30], log: { warn() {} },
    sendDM: async (id, content) => { if (fail) { fail = false; throw new Error('DMs closed'); } dms.push([id, content]); } });
  return { remind, dms, fired };
}

test('reminders: one DM per threshold, deduped; none when attacks are done', async () => {
  const r = reminderRig({ w: war(100) });
  assert.equal(await r.remind(), 1);
  assert.equal(await r.remind(), 0);
  assert.match(r.dms[0][1], /Bryen\*\*: 2 attacks left in war vs \*\*Rivals\*\*/);
  const done = reminderRig({ w: war(20, [{ stars: 3 }, { stars: 3 }]) });
  assert.equal(await done.remind(), 0);
});

test('reminders: a failed DM is retried next pass; private war logs are skipped quietly', async () => {
  const r = reminderRig({ w: war(25), failDm: true });
  assert.equal(await r.remind(), 0);
  assert.equal(await r.remind(), 1);
  const priv = reminderRig({ clanWar: async () => { throw Object.assign(new Error('private'), { status: 403 }); } });
  assert.equal(await priv.remind(), 0);
});

test('reminders: CWL round is found when the regular war is notInWar', async () => {
  const dms = [];
  const cwlRound = { ...war(50), startTime: 'cwl1' };
  const coc = {
    player: async () => player(),
    clanWar: async () => ({ state: 'notInWar' }),
    leagueGroup: async () => ({ rounds: [{ warTags: ['#R1'] }] }),
    cwlWar: async () => cwlRound,
  };
  const remind = createReminders({ coc, links: { reminderUsers: () => [{ id: 'u1', tags: [ME] }] }, fired: new Set(), log: { warn() {} }, sendDM: async (id, c) => dms.push(c) });
  assert.equal(await remind(), 1);
  assert.match(dms[0], /in CWL vs/);
});

function fakeInteraction(name, opts = {}) {
  const replies = [];
  return {
    replies, commandName: name, user: { id: 'u1' },
    options: { getString: (k) => opts[k] ?? null },
    deferReply: async () => {}, editReply: async (x) => replies.push(x),
  };
}

test('commands: /link verifies the API token when given; bad token links nothing', async () => {
  const links = createLinks(path.join(tmp(), 'l.json'));
  const coc = { player: async () => player(), verifyToken: async () => ({ status: 'invalid' }) };
  const bad = fakeInteraction('link', { tag: ME, api_token: 'abc' });
  assert.equal(await handleCompanion(bad, { coc, links }), true);
  assert.match(bad.replies[0], /not valid/);
  assert.equal(links.tags('u1').length, 0);
  coc.verifyToken = async () => ({ status: 'ok' });
  const ok = fakeInteraction('link', { tag: ME, api_token: 'abc' });
  await handleCompanion(ok, { coc, links });
  assert.match(ok.replies[0], /Linked \*\*Bryen\*\*.*verified/);
});

test('commands: personal commands need a linked account; other names fall through', async () => {
  const links = createLinks(path.join(tmp(), 'l.json'));
  const i = fakeInteraction('mywar');
  await handleCompanion(i, { coc: {}, links });
  assert.match(i.replies[0], /Link an account first/);
  const other = fakeInteraction('mywar', { tag: '#Q00' });
  links.link('u1', ME);
  await handleCompanion(other, { coc: {}, links });
  assert.match(other.replies[0], /not linked to you/);
  assert.equal(await handleCompanion(fakeInteraction('lockdown'), { coc: {}, links }), false);
});

test('commands: names are unique and the companion set is registered', () => {
  const names = definitions.map((d) => d.name);
  assert.equal(new Set(names).size, names.length);
  for (const n of ['link', 'unlink', 'me', 'player', 'mywar', 'cwl', 'progress', 'remind', 'status', 'war']) assert.ok(names.includes(n), n);
});

test('health: fresh heartbeat is ok, stale or missing is not', () => {
  const dir = tmp();
  assert.equal(checkHealth(dir, { maxAgeSeconds: 60 }).ok, false);
  writeHeartbeat(dir, 1000);
  assert.equal(checkHealth(dir, { maxAgeSeconds: 60, now: 31000 }).ok, true);
  assert.equal(checkHealth(dir, { maxAgeSeconds: 60, now: 120000 }).ok, false);
});
