// One bot: single-instance lock, in-place upgrade from War Oracle data, the dry run of every command,
// and the read-only live check (Discord and the Clash API are stubs here: no network).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { acquireLock } = require('../src/lock');
const { runLiveCheck } = require('../src/livecheck');
const { runDryRun, commandPaths } = require('../scripts/dryrun');
const { definitions } = require('../src/commands');
const { createApp } = require('../src/app');
const { createClient } = require('../src/coc');
const { alertKey } = require('../src/war');
const { fixtureFetch, fakeDiscord, loadFixture } = require('./helpers/fakes');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cc-live-'));
const DISCORD_TOKEN = `${'N'.repeat(24)}.${'c'.repeat(6)}.${'d'.repeat(38)}`;
const COC_KEY = `eyJ${'h'.repeat(20)}.${'p'.repeat(40)}.${'s'.repeat(40)}`;
const res = (status, body = {}) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });

test('lock: a second copy on the same data folder is refused; a stale lock is replaced; release is safe', () => {
  const dir = tmp();
  const a = acquireLock(dir, { pid: 111, isAlive: () => true });
  assert.equal(a.ok, true);
  const b = acquireLock(dir, { pid: 222, isAlive: (pid) => pid === 111 });
  assert.deepEqual([b.ok, b.pid], [false, 111]);
  assert.equal(acquireLock(dir, { pid: 111, isAlive: () => true }).ok, true); // same process restarting in place
  // The holder died without cleaning up (power cut): the next start takes over.
  const c = acquireLock(dir, { pid: 333, isAlive: () => false });
  assert.equal(c.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(c.file, 'utf8')).pid, 333);
  a.release(); // an old handle must not remove someone else's lock
  assert.ok(fs.existsSync(c.file));
  c.release();
  assert.ok(!fs.existsSync(c.file));
  // A lock from before a reboot is stale even if that process id is alive again (power cut on the Pi).
  const boot1 = tmp();
  assert.equal(acquireLock(boot1, { pid: 800, isAlive: () => true, bootAt: 1_000_000 }).ok, true);
  assert.equal(acquireLock(boot1, { pid: 801, isAlive: () => true, bootAt: 1_000_000 + 30_000 }).ok, false); // same boot (clock jitter)
  assert.equal(acquireLock(boot1, { pid: 801, isAlive: () => true, bootAt: 1_000_000 + 3600e3 }).ok, true); // after a reboot
  fs.writeFileSync(path.join(dir, 'bot.lock'), 'garbage');
  assert.equal(acquireLock(dir, { pid: 444, isAlive: () => true }).ok, true);
  assert.equal(acquireLock(tmp()).ok, true); // real pid, real liveness check
});

test('one bot: a War Oracle data folder is taken over in place, with no repeated alert', async () => {
  const dataDir = tmp();
  const now = Date.UTC(2026, 11, 5, 12);
  const war = loadFixture('clans_2Q82LRL_currentwar', now);
  // What War Oracle 2.0 left behind: its sent-alert keys and its war snapshot, same names and format.
  fs.writeFileSync(path.join(dataDir, 'alerts_sent.json'), JSON.stringify([720, 120].map((t) => alertKey('%232Q82LRL', war, t))));
  fs.writeFileSync(path.join(dataDir, 'war_snapshot.json'), JSON.stringify({ state: 'warEnded', clan: { name: 'Old War' } }));
  const discord = fakeDiscord();
  const config = { cocToken: 'k', clanTag: '%232Q82LRL', alertsChannelId: '111111111111111111', alertMinutes: [720, 120, 30], pollSeconds: 180, ownerIds: [], gamesSchedule: {}, commandsChannelId: '', dataDir };
  const app = createApp({ config, sendTo: discord.sendTo, sendDM: discord.sendDM, now: () => now, log: { warn() {}, error() {}, log() {} }, coc: createClient({ token: 'k', clanTag: config.clanTag, fetchImpl: fixtureFetch({ now: () => now }), now: () => now, minIntervalMs: 0 }) });
  await app.tick();
  assert.equal(discord.posts.length, 0, 'the 120m alert War Oracle already posted is not posted again');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'war_snapshot.json'), 'utf8')).clan.name, 'Iron Wolves');
  await app.stop();
});

test('dry run: every registered command and subcommand is exercised and answers', async () => {
  const lines = [];
  const r = await runDryRun({ out: (l) => lines.push(l), verbose: false });
  assert.equal(r.ok, true, lines.filter((l) => l.startsWith('✖')).join('\n'));
  assert.deepEqual([...new Set(r.paths)].sort(), commandPaths(definitions).sort());
  assert.equal(commandPaths(definitions).length, 29);
  assert.match(lines.join('\n'), /DRY RUN PASS/);
});

function liveRig({ app = { id: '1373', name: 'Clash Commander', owner: { username: 'bryen' } }, guilds = [{ id: '555555555555555555', name: 'Iron Wolves HQ' }], registered = definitions.map((d) => ({ name: d.name })), cocFail, mutate } = {}) {
  const seen = [];
  const coc = fixtureFetch({ fail: cocFail, mutate });
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url, method: init.method || 'GET' });
    if (!url.includes('discord.com')) return coc(url, init);
    if (url.endsWith('/gateway')) return res(200, {});
    if (url.endsWith('/users/@me')) return res(200, { username: app.name });
    if (url.endsWith('/applications/@me')) return res(200, app);
    if (url.endsWith('/users/@me/guilds')) return res(200, guilds);
    if (/\/commands$/.test(url)) return res(200, registered);
    return res(404, {});
  };
  return { fetchImpl, seen };
}
const liveEnv = (over = {}) => ({ DISCORD_TOKEN, COC_TOKEN: COC_KEY, DATA_DIR: tmp(), ...over });
async function live(rigOpts, { env = liveEnv(), tag = '#2PP0JC8' } = {}) {
  const lines = [];
  const rig = liveRig(rigOpts);
  const r = await runLiveCheck({ env, tag, fetchImpl: rig.fetchImpl, out: (l) => lines.push(l) });
  return { r, text: lines.join('\n'), seen: rig.seen };
}

test('live check: passes on a healthy setup, reads only, and prints no secret', async () => {
  const { r, text, seen } = await live();
  assert.equal(r.ok, true, text);
  for (const m of [/Bot identity: "Clash Commander"/, /Servers: 1: Iron Wolves HQ/, /Slash commands: all 25 registered globally/, /Clan Games source: "Games Champion" achievement present/, /Raid member: has tag, name, attacks, attackLimit, bonusAttackLimit, capitalResourcesLooted/, /War member: has/, /War attack \(feed, report\): has attackerTag, defenderTag, stars, destructionPercentage, order/, /Bot process: not started yet/, /LIVE CHECK PASSED/]) assert.match(text, m);
  assert.ok(seen.every((s) => s.method === 'GET'), 'the live check must never write');
  assert.ok(seen.every((s) => !/verifytoken|\/messages|\/channels/.test(s.url)));
  assert.ok(!text.includes(DISCORD_TOKEN) && !text.includes(COC_KEY) && !/NNNN|hhhh/.test(text));
  assert.ok(seen.every((s) => !s.url.includes(DISCORD_TOKEN) && !s.url.includes(COC_KEY)));
});

test('live check: stops at preflight when a token is missing', async () => {
  const { r, text, seen } = await live({}, { env: { DATA_DIR: tmp() } });
  assert.equal(r.ok, false);
  assert.match(text, /DISCORD_TOKEN: not set/);
  assert.match(text, /LIVE CHECK FAILED/);
  assert.ok(seen.every((s) => !s.url.includes('/applications/')));
});

test('live check: wrong app, no servers, commands not registered yet, old commands, bad GUILD_ID', async () => {
  const wrong = await live({ app: { id: '9', name: 'War Oracle', owner: { username: 'bryen' } }, guilds: [], registered: [] }, { tag: '' });
  assert.equal(wrong.r.ok, true); // warnings, not failures: nothing is broken yet
  assert.match(wrong.text, /belongs to "War Oracle", not Clash Commander/);
  assert.match(wrong.text, /in no server yet/);
  assert.match(wrong.text, /none registered globally yet\. That is normal before the first/);
  assert.match(wrong.text, /Field check: skipped/);
  assert.equal(wrong.r.warned, 3);

  const old = await live({ registered: [{ name: 'ping' }, { name: 'war' }, { name: 'oracle' }] }, { tag: '' });
  assert.match(old.text, /missing: help, status, lockdown/);
  assert.match(old.text, /Old slash commands: still registered from an earlier bot version: oracle/);

  const guild = await live({}, { env: liveEnv({ GUILD_ID: '777777777777777777' }), tag: '' });
  assert.equal(guild.r.ok, false);
  assert.match(guild.text, /GUILD_ID: the bot is not in that server/);
  assert.ok(guild.seen.some((s) => s.url.endsWith('/applications/1373/guilds/777777777777777777/commands')));
});

test('live check: flags an API response that lacks a field the bot reads; private war log is a warning', async () => {
  const renamed = await live({ mutate: (name, json) => {
    if (name === 'clans_2Q82LRL_capitalraidseasons') for (const m of json.items[0].members) { m.looted = m.capitalResourcesLooted; delete m.capitalResourcesLooted; }
    if (name === 'players_2PP0JC8') json.achievements = json.achievements.filter((a) => a.name !== 'Games Champion');
    return json;
  } });
  assert.equal(renamed.r.ok, false);
  assert.match(renamed.text, /✖ Raid member: the API response has no capitalResourcesLooted/);
  assert.match(renamed.text, /✖ Clan Games source: no "Games Champion"/);

  const priv = await live({ cocFail: { clans_2Q82LRL_currentwar: { status: 403, reason: 'accessDenied' }, clans_2Q82LRL_currentwar_leaguegroup: { status: 404, reason: 'notFound' } } });
  assert.equal(priv.r.ok, true, priv.text);
  assert.match(priv.text, /⚠ War \(\/mywar, \/calls\): refused \(private war log/);
  assert.match(priv.text, /• CWL group \(\/cwl\): nothing there right now/);

  const nobody = await live({}, { tag: '#QQQQQQ' });
  assert.match(nobody.text, /✖ Player: no player with tag #QQQQQQ/);
});

test('live check: reports a running bot from its heartbeat, and a stale one as stopped', async () => {
  const dir = tmp();
  const { writeHeartbeat } = require('../src/health');
  writeHeartbeat(dir, Date.now());
  const up = await live({}, { env: liveEnv({ DATA_DIR: dir }), tag: '' });
  assert.match(up.text, /✔ Bot process: running: heartbeat \d+s ago/);
  writeHeartbeat(dir, Date.now() - 3600e3);
  const stale = await live({}, { env: liveEnv({ DATA_DIR: dir }), tag: '' });
  assert.match(stale.text, /⚠ Bot process: last heartbeat was 60 minutes ago/);
});
