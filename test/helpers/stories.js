// Whole stories through the REAL bot: createApp (poller, tracker, store, reminders, boards, owner
// notices, every message builder) with the same fakes as `npm run smoke`: a fake clock, the fixture
// Clash API (scripted so the war moves with the clock) and a fake Discord that can refuse sends.
// No network, no tokens. Used by test/stories.test.js (STORIES_PRINT=1 prints every transcript).
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createClient } = require('../../src/coc');
const { createApp } = require('../../src/app');
const { readJsonSafe } = require('../../src/store');
const { fixtureFetch, fakeDiscord, fakeInteraction, loadFixture, cocTime } = require('./fakes');

const MIN = 60e3;
const HOUR = 3600e3;
const OWNER = '900000000000000001';
const MEMBER = '900000000000000002';
const CH = { alerts: '111111111111111111', reports: '222222222222222222', feed: '333333333333333333' };
const CH_NAME = { [CH.alerts]: '#war-alerts', [CH.reports]: '#war-reports', [CH.feed]: '#war-feed' };
const quietLog = () => { const lines = []; const f = (lvl) => (...a) => lines.push(`${lvl} ${a.map(String).join(' ')}`); return { lines, log: f('log'), warn: f('warn'), error: f('error') }; };

// ---- the scripted war ----------------------------------------------------------------------------
// The fixture war (Iron Wolves vs Night Raiders, 5v5, 2 attacks each), moved onto a timeline:
// preparation from `prepStart` (23h; a CWL round 24h, so the next round's battle starts as this one ends), battle day 24h from `start`, ended at `end`, gone from the API at
// `gone`. Our fixture attacks (orders 1..6) happen one every 3 hours of battle day; members in `idle`
// never attack.
function scriptedWar({ prepStart, cwl = false, gone = Infinity, prepHours = cwl ? 24 : 23, idle = [] }) {
  const start = prepStart + prepHours * HOUR;
  const end = start + 24 * HOUR;
  const base = loadFixture('clans_2Q82LRL_currentwar', start);
  const attackAt = (order) => start + order * 3 * HOUR;
  function at(t) {
    if (t < prepStart || t >= gone) return { state: 'notInWar', reason: 'notInWar' };
    const state = t < start ? 'preparation' : t < end ? 'inWar' : 'warEnded';
    const war = JSON.parse(JSON.stringify(base));
    Object.assign(war, { state, preparationStartTime: cocTime(prepStart), startTime: cocTime(start), endTime: cocTime(end) });
    if (cwl) delete war.attacksPerMember; // CWL rounds come without it: one attack each
    const best = new Map();
    for (const m of war.clan.members) {
      let list = idle.includes(m.tag) ? [] : (m.attacks || []).filter((a) => state !== 'preparation' && attackAt(a.order) <= t);
      if (cwl) list = list.slice(0, 1);
      m.attacks = list;
      if (!list.length) delete m.attacks;
      for (const a of list) {
        const b = best.get(a.defenderTag) || { stars: 0, d: 0 };
        best.set(a.defenderTag, { stars: Math.max(b.stars, a.stars), d: Math.max(b.d, a.destructionPercentage) });
      }
    }
    const progress = state === 'preparation' ? 0 : Math.min(1, (t - start) / (end - start));
    war.clan.stars = [...best.values()].reduce((s, b) => s + b.stars, 0);
    war.clan.destructionPercentage = Math.round(([...best.values()].reduce((s, b) => s + b.d, 0) / war.teamSize) * 10) / 10;
    war.clan.attacks = war.clan.members.reduce((s, m) => s + (m.attacks?.length || 0), 0);
    war.opponent.stars = Math.round(9 * progress);
    war.opponent.destructionPercentage = Math.round(70.1 * progress * 10) / 10;
    return war;
  }
  return { at, prepStart, start, end };
}

// A raid weekend: Friday 07:00 UTC to Monday 07:00 UTC, the fixture's raiders.
function scriptedRaid({ start }) {
  const end = start + 72 * HOUR;
  const base = loadFixture('clans_2Q82LRL_capitalraidseasons', start);
  return {
    start, end,
    at(t) {
      const s = JSON.parse(JSON.stringify(base));
      s.items[0] = { ...s.items[0], state: t < end ? 'ongoing' : 'ended', startTime: cocTime(start), endTime: cocTime(end) };
      return s;
    },
  };
}

// ---- the world -----------------------------------------------------------------------------------
// t0: start time. serve(name, t): scripted API answers (undefined = fixture file, null = 404).
// apiDown(t): { status, reason } / { network: true } while the Clash API is down.
// refuse(kind, id, payload, t): an error to throw instead of delivering a Discord send.
function createWorld({ t0, serve = () => undefined, apiDown = () => null, refuse = () => null, alertMinutes = [720, 120, 30], feed = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-story-'));
  const clock = { t: t0, shift: 0 }; // shift: clock jumps move the tick schedule too
  const now = () => clock.t;
  const logs = quietLog();
  const fetchImpl = fixtureFetch({ now, serve, fail: (name) => apiDown(clock.t, name) || undefined });
  const discord = fakeDiscord({ now, refuse: (kind, id, payload) => refuse(kind, id, payload, clock.t) });
  const config = {
    discordToken: '', cocToken: 'story-key', clanTag: '%232Q82LRL', guildId: '', commandsChannelId: '',
    statusChannelId: '', statsChannelId: '', alertsChannelId: CH.alerts, reportChannelId: CH.reports, feedChannelId: feed ? CH.feed : '',
    warReports: true, pollSeconds: 180, alertMinutes, ownerIds: [OWNER], gamesSchedule: {}, dataDir,
  };
  // Retry waits of the API client pass on the fake clock, as they would in real time.
  const boot = () => createApp({
    config, sendTo: discord.sendTo, sendDM: discord.sendDM, log: logs, now,
    coc: createClient({ token: config.cocToken, clanTag: config.clanTag, fetchImpl, now, sleep: async (ms) => { clock.t += ms; }, minIntervalMs: 0, baseDelayMs: 200 }),
  });
  let app = boot();
  const events = []; // restarts, outages and clock jumps, for the transcript
  return {
    clock, config, discord, logs, dataDir, events,
    get app() { return app; },
    note(text) { events.push({ at: clock.t, text }); },
    async restart(downMs = 0) {
      await app.stop();
      events.push({ at: clock.t, text: `bot stopped${downMs ? ` for ${Math.round(downMs / MIN)} min` : ''} (restart)` });
      clock.t += downMs;
      clock.shift += downMs;
      app = boot();
      events.push({ at: clock.t, text: 'bot started again on the same data folder' });
    },
    jump(ms) { events.push({ at: clock.t, text: `clock jumps ${ms > 0 ? 'forward' : 'back'} ${Math.round(Math.abs(ms) / MIN)} min` }); clock.t += ms; clock.shift += ms; },
    // A member links an account and turns reminders on, through the real slash commands.
    async member() {
      for (const [name, opts] of [['link', { tag: '#2PP0JC8' }], ['remind', { mode: 'on' }]]) {
        const i = fakeInteraction(name, opts, { userId: MEMBER });
        await app.handle(i);
        if (!/Linked|I will DM you/.test(i.text)) throw new Error(`/${name} failed: ${i.text}`);
      }
    },
    // Tick every poll interval until `until` (inclusive); `each(t)` runs before every tick.
    // Like setInterval: ticks are scheduled every `every` ms; API retry waits (which move the clock)
    // only delay a tick, they never add one.
    async runUntil(until, { every = config.pollSeconds * 1000, each = null } = {}) {
      for (let next = clock.t; next + clock.shift <= until; next += every) {
        clock.t = Math.max(clock.t, next + clock.shift);
        if (each) await each(clock.t);
        await app.tick();
      }
      clock.t = Math.max(clock.t, until);
      clock.shift = 0;
    },
    heartbeat: () => readJsonSafe(path.join(dataDir, 'heartbeat.json'), null),
    async close() { await app.stop().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

// ---- the transcript --------------------------------------------------------------------------------
const embedOf = (p) => { const e = p.payload?.embeds?.[0]; return e ? (e.toJSON ? e.toJSON() : e) : null; };

// Every message that went out, in order: { at, to, kind, text, title }.
function transcript(world) {
  const rows = [
    ...world.discord.posts.map((p) => ({ at: p.at, to: CH_NAME[p.channelId] || `#${p.channelId}`, text: p.payload.content || '', title: embedOf(p)?.title || '', embed: embedOf(p), payload: p.payload })),
    ...world.discord.dms.map((d) => ({ at: d.at, to: d.userId === OWNER ? 'DM owner' : 'DM member', text: d.content, title: '' })),
  ].sort((a, b) => a.at - b.at);
  return rows.map((r) => ({ ...r, kind: kindOf(r) }));
}

function kindOf(r) {
  if (r.to === 'DM owner') return /^✅/.test(r.text) ? 'owner-fixed' : 'owner-problem';
  if (r.to === 'DM member') return /raid attack/.test(r.text) ? 'dm-raid' : 'dm-war';
  if (/^🚨/.test(r.text)) return 'alert';
  if (/^⚔️ New/.test(r.text)) return 'matchup';
  if (r.to === '#war-feed') return 'feed';
  if (/^(🏆|❌|🤝)/.test(r.text)) return 'report';
  if (/^🏰 Raid weekend over/.test(r.text)) return 'raid-summary';
  return 'other';
}

// "ends in 1h 40m" / "ends in 45m" -> minutes (null when absent).
function minutesIn(text) {
  const m = /ends in (?:(\d+)h)? ?(?:(\d+)m)?/.exec(text || '');
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] || 0) * 60 + Number(m[2] || 0);
}

const stamp = (t, ref) => {
  const d = new Date(t);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()];
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  if (ref == null) return `${day} ${hm} UTC`;
  const diff = Math.round((t - ref) / MIN);
  const a = Math.abs(diff);
  return `${day} ${hm} UTC (${diff < 0 ? 'end -' : 'end +'}${Math.floor(a / 60)}h${String(a % 60).padStart(2, '0')})`;
};

// The transcript as text lines (STORIES_PRINT=1 node --test test/stories.test.js).
function render(world, { ref = null } = {}) {
  const rows = [
    ...transcript(world).map((r) => ({ at: r.at, line: `${r.to.padEnd(13)} ${r.text.split('\n')[0]}${r.title && !r.text.startsWith(r.title) ? `  [embed: ${r.title}]` : ''}` })),
    ...world.events.map((e) => ({ at: e.at, line: `-- ${e.text}` })),
    ...world.discord.refused.map((x) => ({ at: x.at, line: `xx Discord refused a send to ${CH_NAME[x.id] || (x.id === OWNER ? 'the owner' : x.id)}: ${x.error}` })),
  ].sort((a, b) => a.at - b.at);
  return rows.map((r) => `${stamp(r.at, ref)}  ${r.line}`);
}

module.exports = { createWorld, scriptedWar, scriptedRaid, transcript, render, minutesIn, kindOf, OWNER, MEMBER, CH, MIN, HOUR };
