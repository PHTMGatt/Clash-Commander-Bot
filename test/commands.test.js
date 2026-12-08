// Commands (12-07): /help covers every command, tag autocomplete, one Discord member per linked
// account (a verified link moves it), /war matchup and /war report, reminder time stamps.
// Fixtures and fakes only: nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { definitions, HELP, helpEmbed } = require('../src/commands');
const { commandPaths } = require('../scripts/dryrun');
const { createLinks } = require('../src/links');
const { createReminders } = require('../src/reminders');
const { fixtureFetch, fakeInteraction } = require('./helpers/fakes');

const SAT = Date.UTC(2026, 11, 5, 12);
const OWNER = '545066022655229955';
const TAG = '#2PP0JC8';
const quiet = { warn() {}, error() {}, log() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-cmd-'));
const json = (e) => (e.toJSON ? e.toJSON() : e);

function makeApp(configOver = {}) {
  const config = { cocToken: 'k', clanTag: '%232Q82LRL', alertsChannelId: '111111111111111111', alertMinutes: [720, 120, 30], pollSeconds: 180, ownerIds: [OWNER], gamesSchedule: {}, commandsChannelId: '', dataDir: tmp(), ...configOver };
  const coc = createClient({ token: 'k', clanTag: config.clanTag, fetchImpl: fixtureFetch({ now: () => SAT }), minIntervalMs: 0, now: () => SAT });
  const app = createApp({ config, coc, now: () => SAT, log: quiet, sendTo: async () => ({ id: 'm1' }), sendDM: async () => {}, editMessage: async () => {} });
  return { app, config };
}

test('/help lists every registered command path exactly once, grouped, within Discord limits', async () => {
  const listed = HELP.flatMap(([, paths]) => paths);
  assert.deepEqual([...listed].sort(), commandPaths(definitions).sort());
  assert.equal(new Set(listed).size, listed.length);
  const e = json(helpEmbed());
  assert.ok(e.fields.every((f) => f.value.length <= 1024 && f.name.length <= 256));
  assert.match(e.fields.find((f) => f.name === 'Bot owner').value, /`\/cleanup` delete the bot's own/);
  const { app } = makeApp();
  const i = fakeInteraction('help');
  await app.handle(i);
  assert.equal(i.ephemeral, true);
  assert.match(i.text, /Start here/);
  await app.stop();
});

test('every command and option description reads as a sentence and fits Discord', () => {
  const walk = (o, at) => {
    assert.ok(o.description && o.description.length <= 100, `${at}: description`);
    assert.ok(/^[A-Z0-9@'"]/.test(o.description) || /^on or off$/.test(o.description), `${at}: starts with a capital (${o.description})`);
    for (const x of o.options || []) walk(x, `${at} ${x.name}`);
  };
  for (const d of definitions) walk(d, `/${d.name}`);
});

test('autocomplete: suggests only your own linked accounts, by name, filtered by what you type', async () => {
  const { app } = makeApp();
  await app.handle(fakeInteraction('link', { tag: TAG }, { userId: 'u1' }));
  const ask = async (userId, typed, commandName = 'mywar') => {
    let got = null;
    await app.autocomplete({ commandName, user: { id: userId }, options: { getFocused: () => typed }, respond: async (c) => { got = c; } });
    return got;
  };
  assert.deepEqual(await ask('u1', ''), [{ name: 'Bryen #2PP0JC8', value: '#2PP0JC8' }]);
  assert.deepEqual(await ask('u1', 'bry'), [{ name: 'Bryen #2PP0JC8', value: '#2PP0JC8' }]);
  assert.deepEqual(await ask('u1', '#2pp'), [{ name: 'Bryen #2PP0JC8', value: '#2PP0JC8' }]);
  assert.deepEqual(await ask('u1', 'zzz'), []);
  assert.deepEqual(await ask('u2', ''), [], 'nobody sees another member\'s accounts');
  // A failing respond() never escapes.
  await assert.doesNotReject(app.autocomplete({ commandName: 'mywar', user: { id: 'u1' }, options: { getFocused: () => '' }, respond: async () => { throw new Error('10062'); } }));
  // Personal tag options autocomplete; /link (a new tag) does not.
  const opt = (n) => definitions.find((d) => d.name === n).options.find((o) => o.name === 'tag');
  assert.equal(opt('mywar').autocomplete, true);
  assert.equal(opt('unlink').autocomplete, true);
  assert.ok(!opt('link').autocomplete);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.match(src, /isAutocomplete\(\)\) return void app\.autocomplete/);
  await app.stop();
});

test('linking: one member per account; only the in-game API token moves it; up to 5 each; unlink', async () => {
  const { app, config } = makeApp();
  const run = async (name, opts, userId) => { const i = fakeInteraction(name, opts, { userId }); await app.handle(i); return i.text; };
  assert.match(await run('link', { tag: TAG }, 'first'), /Linked \*\*Bryen\*\*/);
  assert.match(await run('link', { tag: TAG }, 'second'), /already linked to another member[\s\S]*api_token|already linked to another member.*API token/);
  assert.equal(app.links.ownerOf(TAG), 'first');
  // The verified link (fixture token answers ok) moves it.
  assert.match(await run('link', { tag: TAG, api_token: 'abc' }, 'second'), /verified[\s\S]*moved to you/);
  assert.equal(app.links.ownerOf(TAG), 'second');
  assert.deepEqual(app.links.tags('first'), []);
  // Relinking your own account is fine and keeps verified.
  assert.match(await run('link', { tag: TAG }, 'second'), /Linked/);
  assert.equal(app.links.account('second', TAG).verified, true);
  assert.match(await run('unlink', { tag: '#2pp0jc8' }, 'second'), /Unlinked #2PP0JC8/);
  assert.match(await run('unlink', { tag: TAG }, 'second'), /was not linked to you/);
  assert.match(await run('unlink', { tag: 'bad tag!' }, 'second'), /not a valid Clash of Clans tag/);
  await app.stop();
  // Store level: names are remembered, and the cap is a clear user message.
  const l = createLinks(path.join(tmp(), 'links.json'));
  l.link('u', '#2PP0JC8', { name: 'Bryen' });
  assert.equal(l.account('u', '#2PP0JC8').name, 'Bryen');
  l.setName('u', '#2PP0JC8', 'Bryen II');
  assert.equal(l.account('u', '#2PP0JC8').name, 'Bryen II');
  for (const t of ['#Q00', '#Q22', '#Q88', '#Q99']) l.link('u', t);
  assert.throws(() => l.link('u', '#QQQ'), (e) => e.status === 400 && /up to 5 accounts\. \/unlink one first/.test(e.message));
  void config;
});

test('/war matchup and /war report: home clan, with clear answers when CLAN_TAG is missing', async () => {
  const { app } = makeApp();
  const run = async (sub, a = app) => { const i = fakeInteraction('war', {}, { sub, userId: 'u1' }); await a.handle(i); return i; };
  const m = await run('matchup');
  assert.match(m.text, /Matchup: Iron Wolves vs Night Raiders \(5v5\)/);
  assert.equal(m.ephemeral, true);
  const r = await run('report');
  assert.match(r.text, /War in progress[\s\S]*MVPs[\s\S]*Thorin/);
  await app.stop();
  const none = makeApp({ clanTag: '' }).app;
  for (const sub of ['status', 'matchup', 'report']) assert.match((await run(sub, none)).text, /need `CLAN_TAG`/);
  await none.stop();
});

test('reminders: the DM carries the end time as Discord timestamps (each member sees their own time zone)', async () => {
  const dms = [];
  const now = Date.UTC(2026, 11, 7, 12);
  const end = now + 100 * 60e3;
  const war = { state: 'inWar', attacksPerMember: 2, startTime: '20261207T000000.000Z', endTime: new Date(end).toISOString().replace(/[-:]/g, ''),
    clan: { tag: '#C', members: [{ tag: TAG, name: 'Bryen', mapPosition: 1, attacks: [] }] }, opponent: { name: 'Them', members: [] } };
  const remind = createReminders({
    coc: { player: async () => ({ tag: TAG, name: 'Bryen', clan: { tag: '#C', name: 'Clan' } }), clanWar: async () => war },
    links: { reminderUsers: () => [{ id: 'u1', tags: [TAG] }] },
    sendDM: async (id, text) => dms.push(text), fired: new Set(), now: () => now, log: quiet, raidThresholds: [],
  });
  assert.equal(await remind(), 1);
  const s = Math.floor(end / 1000);
  assert.match(dms[0], new RegExp(`ends in 1h 40m \\(<t:${s}:t>, <t:${s}:R>\\)`));
});

test('War Oracle parity: BOT_COMMANDS_CHANNEL_ID keeps every command in one channel', async () => {
  const { app } = makeApp({ commandsChannelId: '222222222222222222' });
  for (const name of ['ping', 'war', 'mywar', 'help']) {
    const i = fakeInteraction(name, {}, { channelId: 'elsewhere', sub: name === 'war' ? 'status' : null });
    await app.handle(i);
    assert.match(i.text, /Use commands in <#222222222222222222>/, `/${name}`);
    assert.equal(i.ephemeral, true);
  }
  const ok = fakeInteraction('ping', {}, { channelId: '222222222222222222' });
  await app.handle(ok);
  assert.match(ok.text, /online/);
  await app.stop();
});
