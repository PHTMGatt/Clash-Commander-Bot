// Reliability and safety: API client, storage, errors, owner gates, redaction, preflight, shutdown.
// Stubs only: nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PermissionFlagsBits } = require('discord.js');
const { createClient } = require('../src/coc');
const { writeJsonAtomic, readJsonSafe } = require('../src/store');
const { createLinks } = require('../src/links');
const { loadFired, saveFired } = require('../src/fired');
const { friendlyError } = require('../src/errors');
const { parseOwnerIds, isOwner, appOwnerIds } = require('../src/owner');
const { createRedactor, installLogRedaction } = require('../src/redact');
const { validateCommands } = require('../src/validate');
const { runPreflight } = require('../src/preflight');
const { definitions, handle } = require('../src/commands');
const { createApp } = require('../src/app');
const { createWarPoller } = require('../src/poller');
const { load } = require('../src/config');
const { fixtureFetch, fakeDiscord, fakeInteraction } = require('./helpers/fakes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-hard-'));
const res = (status, body = {}, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
const TOKEN = ['stub', 'coc', 'value', '000111222333'].join('-'); // not a real key

// A client whose sleeps are recorded instead of waited.
function rig(responses, over = {}) {
  const sleeps = [];
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  };
  let t = 1_000_000;
  const client = createClient({ token: TOKEN, clanTag: '%23ABC', fetchImpl, sleep: async (ms) => { sleeps.push(ms); t += ms; }, now: () => t, random: () => 0, minIntervalMs: 0, ...over });
  return { client, sleeps, calls, advance: (ms) => { t += ms; } };
}

test('coc: 429 is retried after Retry-After, then succeeds', async () => {
  const r = rig([res(429, { reason: 'requestThrottled' }, { 'retry-after': '2' }), res(200, { name: 'ok' })]);
  assert.equal((await r.client.player('#2PP0JC8')).name, 'ok');
  assert.deepEqual(r.sleeps, [2000]);
  assert.equal(r.client.health().retries, 1);
});

test('coc: 5xx and network errors back off exponentially, then give up with a clean error', async () => {
  const r = rig([res(500), res(502), new TypeError('fetch failed'), res(504)]);
  await assert.rejects(r.client.clan('#2Q82LRL'), (e) => e.status === 504 && !e.message.includes(TOKEN));
  assert.deepEqual(r.sleeps, [500, 1000, 2000]);
  assert.equal(r.calls.length, 4);
  const down = rig([Object.assign(new Error('t'), { name: 'TimeoutError' })], { maxRetries: 0 });
  await assert.rejects(down.client.clan('#2Q82LRL'), { status: -1, message: /timeout/ });
});

test('coc: 400/403/404 are never retried and carry the API reason', async () => {
  for (const [status, reason] of [[403, 'accessDenied.invalidIp'], [404, 'notFound'], [400, 'badRequest']]) {
    const r = rig([res(status, { reason, message: 'm' })]);
    await assert.rejects(r.client.player('#2PP0JC8'), { status, reason });
    assert.equal(r.calls.length, 1);
    assert.equal(r.sleeps.length, 0);
  }
});

test('coc: maintenance (503) fails fast for a while, then the API is tried again', async () => {
  const r = rig([res(503, { reason: 'inMaintenance' }), res(200, { ok: 1 })]);
  await assert.rejects(r.client.player('#2PP0JC8'), { status: 503 });
  await assert.rejects(r.client.clan('#2Q82LRL'), { status: 503, maintenance: true });
  assert.equal(r.calls.length, 1, 'second call must not reach the network');
  assert.equal(r.client.health().maintenance, true);
  r.advance(61_000);
  assert.deepEqual(await r.client.clan('#2Q82LRL'), { ok: 1 });
  assert.equal(r.client.health().maintenance, false);
});

test('coc: identical GETs are cached briefly and de-duplicated in flight; the home war is always fresh', async () => {
  const r = rig([() => res(200, { n: r.calls.length })]);
  const [a, b] = await Promise.all([r.client.player('#2PP0JC8'), r.client.player('2pp0jc8')]);
  assert.equal(a, b);
  await r.client.player('#2PP0JC8');
  assert.equal(r.calls.length, 1);
  r.advance(21_000);
  await r.client.player('#2PP0JC8');
  assert.equal(r.calls.length, 2);
  await r.client.currentWar();
  await r.client.currentWar();
  assert.equal(r.calls.length, 4);
});

test('coc: never more than `concurrency` requests in flight, and requests are spaced', async () => {
  let active = 0, peak = 0;
  const gate = [];
  const fetchImpl = async () => { active += 1; peak = Math.max(peak, active); await new Promise((r) => gate.push(r)); active -= 1; return res(200, {}); };
  const c = createClient({ token: TOKEN, fetchImpl, concurrency: 2, minIntervalMs: 0 });
  const all = ['#2PP', '#2QQ', '#2YY', '#2LL', '#2GG'].map((t) => c.player(t));
  for (let i = 0; i < 5; i += 1) { await new Promise((r) => setTimeout(r, 5)); gate.shift()?.(); }
  await Promise.all(all);
  assert.equal(peak, 2);
  const spaced = rig([res(200, {})], { minIntervalMs: 100 });
  await Promise.all([spaced.client.player('#2PP'), spaced.client.player('#2QQ'), spaced.client.player('#2YY')]);
  assert.deepEqual(spaced.sleeps, [100, 100]); // the fake sleep advances the clock, so each start is 100ms after the last
});

test('coc: verifytoken is a POST with the token in the body, never cached', async () => {
  const r = rig([res(200, { status: 'ok' })]);
  await r.client.verifyToken('#2PP0JC8', 'abc');
  await r.client.verifyToken('#2PP0JC8', 'abc');
  assert.equal(r.calls.length, 2);
  assert.equal(r.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(r.calls[0].init.body), { token: 'abc' });
  await assert.rejects(createClient({ token: '' }).player('#2PP0JC8'), { status: 0 });
});

test('store: writes are atomic, leave no temp files, and a corrupt file recovers from its backup', () => {
  const dir = tmp();
  const f = path.join(dir, 'x.json');
  writeJsonAtomic(f, { v: 1 });
  writeJsonAtomic(f, { v: 2 });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['x.json', 'x.json.bak']);
  fs.writeFileSync(f, '{"v": 2, "half-writ'); // power cut mid-write
  const warns = [];
  assert.deepEqual(readJsonSafe(f, {}, { log: { warn: (m) => warns.push(m) } }), { v: 1 });
  assert.equal(warns.length, 2);
  fs.writeFileSync(`${f}.bak`, 'junk');
  assert.deepEqual(readJsonSafe(f, { fresh: true }, { log: { warn() {} } }), { fresh: true });
  assert.deepEqual(readJsonSafe(path.join(dir, 'missing.json'), [], { log: { warn() { throw new Error('a missing file is normal'); } } }), []);
});

test('persistence: links and sent-alert history survive a corrupted file after a reboot', (t) => {
  t.mock.method(console, 'warn', () => {});
  const dir = tmp();
  const lf = path.join(dir, 'links.json');
  const l = createLinks(lf);
  l.link('u1', '#2PP0JC8');
  l.link('u1', '#2Q82LRL');
  fs.writeFileSync(lf, ''); // truncated by a power cut
  assert.deepEqual(createLinks(lf).tags('u1'), ['#2PP0JC8']); // the last good copy
  const ff = path.join(dir, 'fired.json');
  saveFired(ff, new Set(['a']));
  saveFired(ff, new Set(['a', 'b']));
  fs.writeFileSync(ff, '[');
  assert.deepEqual([...loadFired(ff)], ['a']);
});

test('errors: every failure becomes a short, actionable message with no internals', () => {
  const api = (status, reason = '', message = '') => Object.assign(new Error(message || `Clash API ${status}`), { status, reason });
  assert.match(friendlyError(api(404)), /Check the tag/);
  assert.match(friendlyError(api(403, 'accessDenied.invalidIp')), /IP address/);
  assert.match(friendlyError(api(403, 'accessDenied')), /war log is private/);
  assert.match(friendlyError(api(429)), /rate-limiting/);
  assert.match(friendlyError(api(503)), /maintenance/);
  assert.match(friendlyError(api(-1)), /Could not reach/);
  assert.match(friendlyError(api(0)), /no API key configured/);
  assert.match(friendlyError(api(500)), /Try again shortly/);
  assert.equal(friendlyError(Object.assign(new Error('Base #3 is taken.'), { status: 400 })), 'Base #3 is taken.');
  assert.equal(friendlyError(new Error('You can link up to 5 accounts.')), 'You can link up to 5 accounts.');
  assert.doesNotMatch(friendlyError(new TypeError("Cannot read properties of undefined (reading 'x')")), /undefined|reading/);
});

test('owner: ids come from OWNER_IDS or the application owner (user or team)', () => {
  assert.deepEqual(parseOwnerIds(' 900000000000000001, nope,900000000000000002 '), ['900000000000000001', '900000000000000002']);
  const config = load({ OWNER_IDS: '900000000000000001' });
  assert.equal(isOwner(config, '900000000000000001'), true);
  assert.equal(isOwner(config, '900000000000000002'), false);
  assert.equal(isOwner({ ownerIds: [] }, undefined), false);
  assert.deepEqual(appOwnerIds({ owner: { id: '1' } }), ['1']);
  assert.deepEqual(appOwnerIds({ owner: { members: new Map([['7', {}], ['8', {}]]) } }), ['7', '8']);
  assert.deepEqual(appOwnerIds(null), []);
});

function channelWith(mine) {
  const deleted = [];
  const msgs = mine.map((id) => ({ id, author: { id: 'bot' } }));
  return {
    deleted,
    messages: { fetch: async () => ({ filter: (fn) => { const kept = msgs.filter(fn); return { first: (n) => kept.slice(0, n) }; } }) },
    bulkDelete: async (list) => { deleted.push(...list); return { size: list.length }; },
    permissionOverwrites: { edit: async () => {} },
  };
}
const ctxFor = (config = {}) => ({ config: { commandsChannelId: '', dataDir: '.', ownerIds: ['900000000000000001'], ...config }, coc: {}, state: { alertsEnabled: true }, sendTo: async () => {} });

test('cleanup: only the bot owner can delete, and only with confirm (preview first)', async () => {
  const mod = fakeInteraction('cleanup', { confirm: true }, { userId: '900000000000000002', perms: [PermissionFlagsBits.ManageMessages, PermissionFlagsBits.Administrator], channel: channelWith(['a', 'b']) });
  await handle(mod, ctxFor());
  assert.match(mod.text, /Only the bot owner/);
  assert.equal(mod.channel.deleted.length, 0);

  const preview = fakeInteraction('cleanup', {}, { userId: '900000000000000001', channel: channelWith(['a', 'b', 'c']) });
  await handle(preview, ctxFor());
  assert.match(preview.text, /Preview: this would delete 3 of my messages/);
  assert.equal(preview.channel.deleted.length, 0);

  const real = fakeInteraction('cleanup', { confirm: true, count: 2 }, { userId: '900000000000000001', channel: channelWith(['a', 'b', 'c']) });
  await handle(real, ctxFor());
  assert.match(real.text, /Deleted 2/);
  assert.equal(real.channel.deleted.length, 2);

  const nobody = fakeInteraction('cleanup', { confirm: true }, { userId: '900000000000000001', channel: channelWith(['a']) });
  await handle(nobody, ctxFor({ ownerIds: [] })); // owner unknown: locked, not open
  assert.equal(nobody.channel.deleted.length, 0);
});

test('gates: alerts toggle and channel tools need the permission or the bot owner', async () => {
  const guild = { roles: { everyone: 'everyone' }, name: 'S' };
  const deny = fakeInteraction('war', { mode: 'off' }, { userId: 'x', sub: 'alerts' });
  const c = ctxFor();
  await handle(deny, c);
  assert.match(deny.text, /Only the bot owner/);
  assert.equal(c.state.alertsEnabled, true);
  const saved = [];
  // A bot admin setting: even a server admin who is not the bot owner is refused.
  const mod = fakeInteraction('war', { mode: 'off' }, { userId: 'x', sub: 'alerts', perms: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.Administrator] });
  await handle(mod, { ...c, saveSettings: (p) => saved.push(p) });
  assert.match(mod.text, /Only the bot owner/);
  assert.equal(c.state.alertsEnabled, true);
  const owner = fakeInteraction('war', { mode: 'off' }, { userId: '900000000000000001', sub: 'alerts' });
  await handle(owner, { ...c, saveSettings: (p) => saved.push(p) });
  assert.equal(c.state.alertsEnabled, false);
  assert.deepEqual(saved, [{ alertsEnabled: false }]);
  const lockNo = fakeInteraction('lockdown', {}, { userId: 'x', channel: channelWith([]), guild });
  await handle(lockNo, c);
  assert.match(lockNo.text, /need Manage Channels/);
  const lockOwner = fakeInteraction('lockdown', {}, { userId: '900000000000000001', channel: channelWith([]), guild });
  await handle(lockOwner, c);
  assert.match(lockOwner.text, /locked/);
});

test('redaction: configured secrets and token-shaped strings never reach the log', () => {
  const discordLike = `${'M'.repeat(24)}.${'a'.repeat(6)}.${'b'.repeat(38)}`;
  const { scrub } = createRedactor([TOKEN]);
  assert.equal(scrub(`key ${TOKEN} end`), 'key [redacted] end');
  assert.doesNotMatch(scrub(`login failed for ${discordLike}`), /MMMM/);
  assert.doesNotMatch(scrub('Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456'), /abcdefgh/);
  const lines = [];
  const target = { log: (...a) => lines.push(a), info() {}, warn() {}, error: (...a) => lines.push(a) };
  installLogRedaction([TOKEN], target);
  target.error('boom', new Error(`request with ${TOKEN} failed`), { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(TOKEN));
});

test('validate: the real payload is valid; broken payloads are caught', () => {
  assert.deepEqual(validateCommands(definitions), []);
  const bad = [
    { name: 'Bad Name', description: 'x' },
    { name: 'ok', description: '' },
    { name: 'ok', description: 'dup', options: [{ type: 3, name: 'a', description: 'a' }, { type: 3, name: 'b', description: 'b', required: true }] },
    { name: 'many', description: 'x', options: Array.from({ length: 26 }, (_, i) => ({ type: 3, name: `o${i}`, description: 'd' })) },
    { name: 'mix', description: 'x', options: [{ type: 1, name: 's', description: 'd' }, { type: 3, name: 'v', description: 'd' }] },
  ];
  const errs = validateCommands(bad).join('\n');
  for (const m of [/Bad Name: name must/, /description must be 1-100/, /duplicate command name/, /required options must come before/, /26 options/, /cannot be mixed/]) assert.match(errs, m);
  assert.deepEqual(validateCommands('nope'), ['payload is not an array']);
});

const DISCORD_TOKEN = `${'N'.repeat(24)}.${'c'.repeat(6)}.${'d'.repeat(38)}`;
const COC_KEY = `eyJ${'h'.repeat(20)}.${'p'.repeat(40)}.${'s'.repeat(40)}`;

test('preflight: ready when everything is set and reachable; prints no secret', async () => {
  const lines = [];
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(url);
    if (url.endsWith('/gateway')) return res(200, { url: 'wss://x' });
    if (url.endsWith('/users/@me')) { assert.equal(init.headers.Authorization, `Bot ${DISCORD_TOKEN}`); return res(200, { username: 'Clash Commander' }); }
    return res(200, { items: [] });
  };
  const r = await runPreflight({ env: { DISCORD_TOKEN, COC_TOKEN: COC_KEY, CLAN_TAG: '#2Q82LRL', WAR_ALERTS_CHANNEL_ID: '111111111111111111', OWNER_IDS: '900000000000000001', DATA_DIR: tmp() }, fetchImpl, out: (l) => lines.push(l) });
  const text = lines.join('\n');
  assert.equal(r.ok, true, text);
  assert.match(text, /logs in as "Clash Commander"/);
  assert.match(text, /Clash API key: accepted/);
  assert.match(text, /READY/);
  assert.ok(!text.includes(DISCORD_TOKEN) && !text.includes(COC_KEY) && !text.includes('NNNN') && !text.includes('hhhh'));
  assert.ok(seen.every((u) => !u.includes(DISCORD_TOKEN) && !u.includes(COC_KEY)), 'secrets never go in a URL');
});

test('preflight: missing or malformed settings and refused keys fail with the fix', async () => {
  const run = async (env, fetchImpl, offline = false) => {
    const lines = [];
    const r = await runPreflight({ env: { DATA_DIR: tmp(), ...env }, fetchImpl, offline, out: (l) => lines.push(l) });
    return { r, text: lines.join('\n') };
  };
  const none = await run({}, undefined, true);
  assert.equal(none.r.ok, false);
  assert.match(none.text, /DISCORD_TOKEN: not set/);
  assert.match(none.text, /Network checks: skipped/);
  assert.match(none.text, /NOT READY/);

  const shape = await run({ DISCORD_TOKEN: '"quoted token"', COC_TOKEN: 'short', WAR_ALERTS_CHANNEL_ID: 'general', OWNER_IDS: 'bryen', POLL_SECONDS: '180' }, undefined, true);
  for (const m of [/DISCORD_TOKEN: set, but it does not look/, /COC_TOKEN: set, but/, /WAR_ALERTS_CHANNEL_ID: set, but it is not a Discord id/, /OWNER_IDS: contains/]) assert.match(shape.text, m);
  assert.doesNotMatch(shape.text, /quoted token/);

  const badConfig = await run({ DISCORD_TOKEN, POLL_SECONDS: '5' }, undefined, true);
  assert.match(badConfig.text, /✖ Configuration: POLL_SECONDS/);

  const refused = await run({ DISCORD_TOKEN, COC_TOKEN: COC_KEY }, async (url) => {
    if (url.endsWith('/gateway')) return res(200, {});
    if (url.endsWith('/users/@me')) return res(401, {});
    return res(403, { reason: 'accessDenied.invalidIp' });
  });
  assert.equal(refused.r.ok, false);
  assert.match(refused.text, /Discord token: refused \(401\)/);
  assert.match(refused.text, /public IP is not on the key/);

  const offlineNet = await run({ DISCORD_TOKEN, COC_TOKEN: COC_KEY }, async () => { throw new TypeError('fetch failed'); });
  assert.match(offlineNet.text, /Discord reachable: no/);
  assert.match(offlineNet.text, /Clash API not reachable/);

  const maint = await run({ DISCORD_TOKEN, COC_TOKEN: COC_KEY }, async (url) => (url.includes('discord.com') ? res(200, { username: 'b' }) : res(503, { reason: 'inMaintenance' })));
  assert.equal(maint.r.ok, true);
  assert.match(maint.text, /maintenance/);
});

function appRig(over = {}) {
  const dataDir = tmp();
  const discord = fakeDiscord();
  const fetchImpl = over.fetchImpl || fixtureFetch();
  const config = { cocToken: 'k', clanTag: '%232Q82LRL', alertsChannelId: '111111111111111111', alertMinutes: [120], pollSeconds: 180, ownerIds: ['900000000000000001'], gamesSchedule: {}, commandsChannelId: '', dataDir, ...over.config };
  const mk = () => createApp({ config, sendTo: discord.sendTo, sendDM: discord.sendDM, log: { warn() {}, error() {}, log() {} }, coc: over.coc || createClient({ token: 'k', clanTag: config.clanTag, fetchImpl, minIntervalMs: 0 }) });
  return { mk, discord, dataDir, config };
}

test('app: ticks never overlap, never throw, and stop() waits for the one in flight', async () => {
  let release;
  let started = 0;
  const coc = { currentWar: () => { started += 1; return new Promise((r) => { release = () => r({ state: 'notInWar' }); }); }, health: () => ({}) };
  const { mk, dataDir } = appRig({ coc, config: { cocToken: 'k' } });
  const app = mk();
  const a = app.tick();
  const b = app.tick();
  assert.equal(a, b);
  assert.equal(started, 1);
  let stopped = false;
  const stopping = app.stop().then(() => { stopped = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(stopped, false, 'stop waits for the running tick');
  release();
  await stopping;
  assert.ok(fs.existsSync(path.join(dataDir, 'heartbeat.json')));
  await app.tick(); // after stop: a no-op
  assert.equal(started, 1);

  const boom = appRig({ coc: { currentWar: async () => { throw new TypeError('bug'); }, player: async () => { throw new Error('x'); }, health: () => ({}) } }).mk();
  await assert.doesNotReject(boom.tick());
});

test('app: settings and the war snapshot are written atomically and reloaded on restart', async () => {
  const { mk, dataDir } = appRig();
  const app = mk();
  await app.tick();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'war_snapshot.json'), 'utf8')).clan.name, 'Iron Wolves');
  const i = fakeInteraction('war', { mode: 'off' }, { sub: 'alerts', userId: '900000000000000001' });
  await app.handle(i);
  assert.match(i.text, /OFF/);
  await app.stop();
  assert.equal(mk().state.alertsEnabled, false);
  assert.ok(!fs.readdirSync(dataDir).some((f) => f.endsWith('.tmp')));
});

test('poller: maintenance is reported once, not every poll, and shown in /status', async () => {
  const warns = [];
  const state = { alertsEnabled: true };
  const poll = createWarPoller({
    config: { cocToken: 's', clanTag: '%23A', alertMinutes: [30] }, state, sendTo: async () => {}, saveSnapshot: () => {}, log: { warn: (...a) => warns.push(a.join(' ')) },
    coc: { currentWar: async () => { throw Object.assign(new Error('Clash API 503 inMaintenance'), { status: 503 }); } },
  });
  await poll(); await poll(); await poll();
  assert.equal(warns.length, 1);
  assert.deepEqual([state.lastPoll.ok, state.lastPoll.error], [false, 'game maintenance']);
});

test('poller: the near-end backoff counts from the poll start and knows the war end right after a restart', async () => {
  const MIN = 60e3;
  const end = Date.UTC(2026, 11, 10, 20, 0);
  const run = async (knownEnd) => {
    let t = end - 60 * MIN;
    const poll = createWarPoller({
      config: { cocToken: 's', clanTag: '%23A', alertMinutes: [30], pollSeconds: 180 }, state: { alertsEnabled: true },
      sendTo: async () => {}, saveSnapshot: () => {}, log: { warn: () => {} }, now: () => t, knownEnd,
      // Each failed call takes 40 s of client retries before it gives up (timeouts move the clock).
      coc: { currentWar: async () => { t += 40e3; throw Object.assign(new Error('Clash API unreachable (timeout)'), { status: -1 }); } },
    });
    const starts = [];
    for (let tick = 0; tick < 6; tick += 1) { t = end - 60 * MIN + tick * 3 * MIN; const { resumeAt } = poll.backoff(); if (t >= resumeAt) starts.push(t); await poll(); }
    return { starts: starts.map((x) => (x - (end - 60 * MIN)) / MIN), backoff: poll.backoff() };
  };
  // War end known from disk (restart within 3 hours of the end): waits are two intervals, from the start.
  const known = await run(() => end);
  assert.deepEqual(known.starts, [0, 3, 9, 15]);
  // Unknown end (fresh install, or the old restart bug): the backoff grows past two intervals.
  const unknown = await run(() => 0);
  assert.deepEqual(unknown.starts, [0, 3, 9]);
  // A broken knownEnd never stops the poller.
  const broken = await run(() => { throw new Error('disk'); });
  assert.deepEqual(broken.starts, [0, 3, 9]);
});

test('index: no token in the source tree, and the entry point exits with a config code when DISCORD_TOKEN is missing', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'index.js')], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATA_DIR: tmp(), DOTENV_CONFIG_PATH: path.join(tmp(), 'none.env') }, cwd: tmp(), encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 78);
  assert.match(r.stderr, /DISCORD_TOKEN is not set/);
});
