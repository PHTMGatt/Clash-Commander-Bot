// `npm run smoke`: runs the whole bot (everything except Discord's gateway) against the API
// fixtures in test/fixtures/api with a fake clock and a fake Discord, in a throwaway data folder.
// No network, no tokens. Exit 0 = every step passed.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PermissionFlagsBits } = require('discord.js');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { checkHealth } = require('../src/health');
const { validateCommands } = require('../src/validate');
const { fixtureFetch, fakeDiscord, fakeInteraction } = require('../test/helpers/fakes');

const OWNER = '900000000000000001';
const MEMBER = '900000000000000002';
const ALERTS = '111111111111111111';
const FAKE_KEY = ['fixture', 'value', 'not', 'real', '000111'].join('-');
const TAG = '#2PP0JC8';

async function runSmoke({ out = console.log } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-smoke-'));
  const quiet = { warn() {}, error() {}, log() {} };
  // Saturday 2026-12-05 12:00 UTC: a raid weekend day, outside Clan Games.
  let base = Date.UTC(2026, 11, 5, 12, 0, 0);
  let offset = 0;
  const now = () => base + offset;
  const later = (seconds = 30) => { offset += seconds * 1000; };

  let fail = {};
  let gamesPoints = 184000;
  let kingLevel = 90;
  const fetchImpl = fixtureFetch({
    now: () => base, // fixture times stay fixed within a phase, so the war does not move
    fail: (name) => (typeof fail === 'function' ? fail(name) : fail[name]),
    mutate: (name, json) => {
      if (name === 'players_2PP0JC8') {
        json.achievements.find((a) => a.name === 'Games Champion').value = gamesPoints;
        json.heroes[0].level = kingLevel;
      }
      return json;
    },
  });
  const config = {
    discordToken: '', cocToken: FAKE_KEY, clanTag: '%232Q82LRL', guildId: '', commandsChannelId: '',
    statusChannelId: '', statsChannelId: '', alertsChannelId: ALERTS, pollSeconds: 180, alertMinutes: [720, 120, 30],
    ownerIds: [OWNER], gamesSchedule: {}, dataDir,
  };
  const discord = fakeDiscord();
  const boot = () => createApp({
    config, sendTo: discord.sendTo, sendDM: discord.sendDM, log: quiet, now,
    coc: createClient({ token: FAKE_KEY, clanTag: config.clanTag, fetchImpl, now, sleep: async (ms) => { offset += ms; }, minIntervalMs: 0, baseDelayMs: 1 }),
  });
  let app = boot();

  const steps = [];
  const check = (name, ok, detail = '') => {
    steps.push({ name, ok: Boolean(ok) });
    out(`${ok ? '✔' : '✖'} ${name}${ok || !detail ? '' : `\n    got: ${String(detail).slice(0, 400)}`}`);
  };
  const run = async (name, opts, who = {}) => {
    later();
    const i = fakeInteraction(name, opts, { userId: OWNER, ...who });
    await app.handle(i);
    return i;
  };
  const expect = async (label, name, opts, pattern, who) => {
    const i = await run(name, opts, who);
    check(label, pattern.test(i.text), i.text);
    return i;
  };

  try {
    check('slash-command payload is valid', validateCommands(app.definitions).length === 0, validateCommands(app.definitions).join('; '));

    // --- Player companion ---
    await expect('/mywar before linking asks to link', 'mywar', {}, /Link an account first/);
    await expect('/link with an API token links and verifies', 'link', { tag: '2pp0jc8', api_token: 'abcd1234' }, /Linked \*\*Bryen\*\* \(#2PP0JC8\).*verified/);
    await expect('/me lists the account and its clan', 'me', {}, /Bryen.*TH16.*Iron Wolves/);
    await expect('/player shows any profile', 'player', { tag: TAG }, /Co-leader of \*\*Iron Wolves\*\*.*Archer Queen 92\/100/s);
    await expect('/mywar shows attacks left and time', 'mywar', {}, /Bryen\*\* \(#2\) in war vs \*\*Night Raiders\*\*, ends in 1h 3\dm[\s\S]*Attacks left: \*\*1\/2\*\*[\s\S]*Score: 11 - 9/);
    await expect('/cwl sums the league', 'cwl', {}, /R1 vs Night Raiders \(W\): ★★★ 100%/);
    await expect('/progress with nothing new', 'progress', {}, /No finished upgrades since 2026-12-05/);
    kingLevel = 91;
    await expect('/progress lists a finished upgrade', 'progress', {}, /Barbarian King 90 → 91/);

    // --- New companion features ---
    await expect('/raids: loot, my attacks, who is left', 'raids', {}, /612,400[\s\S]*4\/6 attacks · 142,900 looted · \*\*2 left\*\*[\s\S]*Thorin[\s\S]*Pippin: not started/);
    await expect('/donations: leaderboard with my row marked', 'donations', {}, /1\. \*\*Thorin\*\*: 3,120 given[\s\S]*➡️ \*\*Bryen\*\*: 1,840 given · 920 recv \(2\.00\)[\s\S]*1 member has not donated/);
    await expect('/call claims an open base', 'call', { base: 5 }, /Bryen\*\* called base \*\*#5\*\* \(TH14 Shagrat\)/);
    await expect('/call refuses a base that is already 3-starred', 'call', { base: 1 }, /already 3-starred/);
    await expect('/call refuses a base that does not exist', 'call', { base: 9 }, /no enemy base #9/);
    const board = await expect('/calls shows the board', 'calls', {}, /#1\*\* TH17 Azog: ✅ done[\s\S]*#5\*\* TH14 Shagrat: 📌 \*\*Bryen\*\*/);
    check('/calls is posted publicly, personal commands are private', board.ephemeral === false && (await run('me', {})).ephemeral === true);
    await expect('/uncall frees it', 'uncall', { base: 5 }, /Freed base \*\*#5\*\*/);
    await expect('/games outside the event explains itself', 'games', {}, /Next Clan Games \(usual schedule\) start/);

    // --- Background work: channel alert + DM reminders, exactly once ---
    await expect('/remind on', 'remind', { mode: 'on' }, /I will DM you/);
    later();
    await app.tick();
    const alert = discord.posts.find((p) => p.channelId === ALERTS);
    check('tick posts one war alert to the alerts channel', discord.posts.length === 1 && /War ends in 1h \d+m: 4 attacks left/.test(JSON.stringify(alert?.payload.embeds[0].toJSON())), JSON.stringify(discord.posts));
    check('tick DMs the war reminder', discord.dms.some((d) => d.userId === OWNER && /1 attack left in war vs \*\*Night Raiders\*\*/.test(d.content)), JSON.stringify(discord.dms));
    check('tick DMs the raid-weekend reminder', discord.dms.some((d) => /2 raid attacks left in \*\*Iron Wolves\*\*'s raid weekend, ends in 1h/.test(d.content)), JSON.stringify(discord.dms));
    check('heartbeat is written for the health check', checkHealth(dataDir, { maxAgeSeconds: 600, now: now() }).ok);
    later(180);
    await app.tick();
    check('a second tick repeats nothing', discord.posts.length === 1 && discord.dms.length === 2, `${discord.posts.length} posts, ${discord.dms.length} DMs`);

    // --- Restart (Pi reboot): state comes back from disk ---
    await app.stop();
    app = boot();
    later(180);
    await app.tick();
    check('after a restart nothing is sent twice', discord.posts.length === 1 && discord.dms.length === 2, `${discord.posts.length} posts, ${discord.dms.length} DMs`);
    await expect('after a restart the link is still there', 'me', {}, /Bryen.*Iron Wolves/);

    // --- Owner and permission gates ---
    await expect('/cleanup is refused for a non-owner, even a moderator', 'cleanup', { confirm: true }, /Only the bot owner/, { userId: MEMBER, perms: [PermissionFlagsBits.ManageMessages] });
    await expect('/war alerts is refused for anyone but the bot owner', 'war', { mode: 'off' }, /Only the bot owner/, { userId: MEMBER, sub: 'alerts', perms: [PermissionFlagsBits.ManageGuild] });
    await expect('/war alerts off works for the owner and is saved', 'war', { mode: 'off' }, /\*\*OFF\*\*.*survives restarts/, { sub: 'alerts' });
    await app.stop();
    app = boot();
    check('the alerts setting survives a restart', app.state.alertsEnabled === false);
    await expect('/war alerts on', 'war', { mode: 'on' }, /\*\*ON\*\*/, { sub: 'alerts' });

    // --- Failure modes ---
    fail = () => ({ status: 503, reason: 'inMaintenance' });
    later(60);
    await expect('maintenance gives a clear message', 'mywar', {}, /in maintenance/);
    const before = fetchImpl.requests.length;
    await app.tick();
    await run('raids', {});
    check('during maintenance the bot backs off instead of hammering the API', fetchImpl.requests.length - before <= 1, `${fetchImpl.requests.length - before} requests`);
    fail = () => ({ status: 403, reason: 'accessDenied.invalidIp', message: 'Invalid authorization: API key does not allow access from IP' });
    later(90);
    await expect('a key from the wrong IP is explained', 'player', { tag: TAG }, /does not allow this bot's IP/);
    fail = {};
    later(90);
    await expect('recovers when the API is back', 'mywar', {}, /Attacks left/);
    const status = await expect('/status reports health', 'status', {}, /Online[\s\S]*Clash API[\s\S]*Linked accounts","value":"1"/);
    check('no reply, post or DM ever contains the API key', ![status.text, JSON.stringify(discord.posts), JSON.stringify(discord.dms)].some((t) => t.includes(FAKE_KEY)));

    // --- Clan Games: baseline the day before, points during the event ---
    base = Date.UTC(2026, 11, 21, 10, 0, 0); offset = 0;
    await app.tick();
    base = Date.UTC(2026, 11, 23, 10, 0, 0); offset = 0;
    gamesPoints += 2350;
    await expect('/games counts points earned this event', 'games', {}, /Live[\s\S]*\*\*2,350\*\* points"/);

    const files = fs.readdirSync(dataDir).join(' ');
    check('data folder holds no secrets', !fs.readdirSync(dataDir).some((f) => fs.readFileSync(path.join(dataDir, f), 'utf8').includes(FAKE_KEY)) && /links\.json/.test(files), files);
  } catch (e) {
    check(`smoke run crashed: ${e.stack}`, false);
  } finally {
    await app.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const passed = steps.filter((s) => s.ok).length;
  out(`\n${passed === steps.length ? 'SMOKE PASS' : 'SMOKE FAIL'} ${passed}/${steps.length} (fixtures only: no Discord, no live Clash API)`);
  return { ok: passed === steps.length, passed, total: steps.length, requests: fetchImpl.requests.length };
}

if (require.main === module) {
  runSmoke().then((r) => process.exit(r.ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { runSmoke };
