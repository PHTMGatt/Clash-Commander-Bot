// Reliability regressions: war poller and slash-command error handling.
// Stubs only: nothing here talks to Discord or the Clash of Clans API.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createWarPoller } = require('../src/poller');
const { handle } = require('../src/commands');

// CoC compact time format, e.g. 20261116T040000.000Z
const cocTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');

const warEndingIn = (minutes, over = {}) => ({
  state: 'inWar',
  attacksPerMember: 2,
  startTime: cocTime(Date.now() - 23 * 3600e3),
  endTime: cocTime(Date.now() + minutes * 60e3),
  clan: { name: 'Us', members: [{ name: 'Ann', attacks: [] }, { name: 'Bee', attacks: [{}, {}] }] },
  opponent: { name: 'Them' },
  ...over,
});

function poller({ wars, sendTo }) {
  const sent = [];
  const saved = [];
  const warnings = [];
  const queue = [...wars];
  const poll = createWarPoller({
    config: { cocToken: 'stub', clanTag: '%23ABC', alertsChannelId: 'alerts', alertMinutes: [720, 120, 30] },
    coc: { currentWar: async () => (queue.length > 1 ? queue.shift() : queue[0]) },
    state: { alertsEnabled: true },
    sendTo: async (channelId, payload) => {
      if (sendTo) await sendTo(channelId, payload);
      sent.push(payload.embeds[0].toJSON().title);
    },
    saveSnapshot: (war) => saved.push(war.state),
    log: { warn: (...args) => warnings.push(args.join(' ')) },
  });
  return { poll, sent, saved, warnings };
}

test('poller: late start posts one alert for the closest threshold, not a burst', async () => {
  // 100 minutes left: 720 and 120 are both due. Old code posted "720m left" and "120m left" together.
  const p = poller({ wars: [warEndingIn(100)] });
  await p.poll();
  await p.poll();
  // The title carries the real time left, not the threshold that triggered it.
  assert.deepEqual(p.sent, ['🚨 War ends in 1h 40m: 2 attacks left']);
});

test('poller: an alert that fails to post is retried on the next poll', async () => {
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) throw new Error('Discord 503');
  };
  const p = poller({ wars: [warEndingIn(100)], sendTo: flaky });
  await p.poll(); // post fails
  assert.deepEqual(p.sent, []);
  assert.ok(p.warnings.some((w) => w.includes('Discord 503')));
  await p.poll(); // old code had already marked it sent, so it was lost for good
  assert.deepEqual(p.sent, ['🚨 War ends in 1h 40m: 2 attacks left']);
  await p.poll();
  assert.equal(p.sent.length, 1, 'still only once after it succeeds');
});

test('poller: snapshot keeps the last war with attack data', async () => {
  // Old code overwrote the ended war with notInWar / the next war's prep, so /war stats lost the results.
  const ended = warEndingIn(-60, { state: 'warEnded' });
  const p = poller({ wars: [ended, { state: 'notInWar' }, warEndingIn(1500, { state: 'preparation' }), warEndingIn(1000)] });
  for (let i = 0; i < 4; i += 1) await p.poll();
  assert.deepEqual(p.saved, ['warEnded', 'inWar']);
});

function fakeInteraction(over = {}) {
  const it = {
    commandName: 'ping',
    channelId: 'chan',
    deferred: false,
    replied: false,
    options: { getSubcommand: () => 'status', getString: () => 'on', getInteger: () => null },
    deferReply: async () => {
      it.deferred = true;
    },
    // Discord rejects late or duplicate replies (e.g. 10062 Unknown interaction).
    reply: async () => {
      throw Object.assign(new Error('Unknown interaction'), { code: 10062 });
    },
    editReply: async () => {
      throw Object.assign(new Error('Unknown interaction'), { code: 10062 });
    },
    ...over,
  };
  return it;
}

const ctx = (configOver = {}) => ({
  config: { commandsChannelId: '', statusChannelId: '', statsChannelId: '', dataDir: '.', clanTag: '%23ABC', ...configOver },
  coc: { currentWar: async () => warEndingIn(100) },
  state: { alertsEnabled: true },
  sendTo: async () => {},
});

test('commands: a failed reply never escapes handle() (unhandled rejection crashes the bot)', async (t) => {
  t.mock.method(console, 'error', () => {});
  await assert.doesNotReject(handle(fakeInteraction({ commandName: 'ping' }), ctx()));
  await assert.doesNotReject(handle(fakeInteraction({ commandName: 'nope' }), ctx()));
  await assert.doesNotReject(handle(fakeInteraction({ commandName: 'war' }), ctx()));
  await assert.doesNotReject(
    handle(fakeInteraction({ commandName: 'war', options: { getSubcommand: () => 'alerts', getString: () => 'off' } }), ctx())
  );
  // Wrong-channel redirect reply sat outside the try block.
  await assert.doesNotReject(handle(fakeInteraction({ channelId: 'other' }), ctx({ commandsChannelId: 'cmds' })));
});

test('commands: replies still go out when Discord accepts them', async () => {
  const replies = [];
  const ok = fakeInteraction({
    reply: async (p) => {
      replies.push(p.content);
    },
    editReply: async (p) => {
      replies.push(typeof p === 'string' ? p : p.content);
    },
  });
  await handle(ok, ctx());
  await handle({ ...ok, commandName: 'war', deferReply: async () => {} }, ctx());
  assert.match(replies[0], /online/);
  assert.match(replies[1], /Posted in <#chan>/);
});

test('poller: an alert already posted before a restart is not posted again', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { loadFired, saveFired } = require('../src/fired');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cc-rel-')), 'alerts_sent.json');
  const war = warEndingIn(100);
  const run = async () => {
    const sent = [];
    const poll = createWarPoller({
      config: { cocToken: 'stub', clanTag: '%23ABC', alertsChannelId: 'alerts', alertMinutes: [720, 120, 30] },
      coc: { currentWar: async () => war },
      state: { alertsEnabled: true },
      sendTo: async (_c, payload) => sent.push(payload.embeds[0].toJSON().title),
      saveSnapshot: () => {},
      fired: loadFired(file),
      saveFired: (fired) => saveFired(file, fired),
      log: { warn: () => {} },
    });
    await poll();
    return sent;
  };
  assert.equal((await run()).length, 1); // first start: one alert
  assert.deepEqual(await run(), []); // "restart": same war, nothing new
  assert.equal(loadFired(path.join(path.dirname(file), 'missing.json')).size, 0);
});

// /status (ported from Clash Commander): shows poll health and never leaks secrets.
const { statusEmbed, definitions } = require('../src/commands');

test('status: /status is registered once', () => {
  assert.equal(definitions.filter((d) => d.name === 'status').length, 1);
});

test('status: reports uptime, last good poll and alerts without secrets', () => {
  const config = { cocToken: 'SECRET-COC', clanTag: '%23ABC', alertsChannelId: 'a', pollSeconds: 180 };
  const e = statusEmbed({ config, state: { alertsEnabled: true, lastPoll: { at: 1000, ok: true, warState: 'inWar' } }, now: 1000 + 125e3, started: 0, nodeVersion: 'v26' });
  const f = Object.fromEntries(e.fields.map((x) => [x.name, x.value]));
  assert.equal(f.Uptime, '0d 0h 2m');
  assert.equal(f['War polling'], 'OK 2m ago (inWar)');
  assert.equal(f.Alerts, 'On');
  assert.doesNotMatch(JSON.stringify(e), /SECRET|ABC/);
});

test('status: a failed poll shows red with the HTTP status only', () => {
  const e = statusEmbed({ config: { cocToken: 'x', clanTag: '%23A', pollSeconds: 30 }, state: { alertsEnabled: false, lastPoll: { at: 0, ok: false, error: 'HTTP 403' } }, now: 30e3, started: 0 });
  const f = Object.fromEntries(e.fields.map((x) => [x.name, x.value]));
  assert.equal(f['War polling'], 'Failed 30s ago: HTTP 403');
  assert.equal(f.Alerts, 'Off (no alerts channel set)');
  assert.equal(e.color, 0xd64545);
});

test('status: war features off when not configured', () => {
  const e = statusEmbed({ config: { pollSeconds: 180 }, state: { alertsEnabled: true } });
  assert.match(e.fields.find((x) => x.name === 'War polling').value, /^Off/);
});

test('poller: records the last poll for /status (404 = no war, not a failure)', async () => {
  const state = { alertsEnabled: true };
  const base = { config: { cocToken: 's', clanTag: '%23A', alertMinutes: [30] }, state, sendTo: async () => {}, saveSnapshot: () => {}, log: { warn() {} } };
  await createWarPoller({ ...base, coc: { currentWar: async () => { const e = new Error('nf'); e.status = 404; throw e; } } })();
  assert.deepEqual([state.lastPoll.ok, state.lastPoll.warState], [true, 'notInWar']);
  await createWarPoller({ ...base, coc: { currentWar: async () => { const e = new Error('bad key abc'); e.status = 403; throw e; } } })();
  assert.deepEqual([state.lastPoll.ok, state.lastPoll.error], [false, 'HTTP 403']);
});
