// Real behaviour, not units: whole stories through the real bot (createApp: poller, tracker, store,
// reminders, owner notices and every message builder) with a fake clock, the scripted fixture Clash
// API and a fake Discord (test/helpers/stories.js, built on the same fakes as `npm run smoke`).
// For every story the ordered transcript of what would be posted is checked: nothing twice, no
// alert or reminder missed while it was still useful, nothing after its moment, every message
// within Discord's limits and silent (no pings), and the owner told once when only he can fix it.
// `STORIES_PRINT=1 node --test test/stories.test.js` prints the transcripts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { overLimits } = require('../src/style');
const S = require('./helpers/stories');

const { HOUR, MIN } = S;
const MON = Date.UTC(2026, 11, 7, 12, 0); // Monday 12:00 UTC: no raid weekend, no Clan Games
const WAR_ALERTS = [720, 120, 30];
const WAR_DMS = [120, 30];

const regularWar = (opts = {}) => S.scriptedWar({ prepStart: MON, gone: MON + 49 * HOUR, ...opts });
const serveWar = (war, extra = () => undefined) => (name, t) => {
  const x = extra(name, t);
  if (x !== undefined) return x;
  if (name === 'clans_2Q82LRL_currentwar') return war.at(t);
  if (name === 'clans_2Q82LRL_currentwar_leaguegroup') return null; // not in CWL
  return undefined;
};

const bucket = (minutes, thresholds) => Math.min(...thresholds.filter((t) => minutes <= t));
const of = (rows, kind) => rows.filter((r) => r.kind === kind);

// The checks every story must pass. expect: { alerts, dms, matchups, reports, feedAttacks, owner }
function assertStory(world, war, expect, label) {
  const rows = S.transcript(world);
  const where = `${label}\n${S.render(world, { ref: war?.end }).join('\n')}`;
  // Every message: known kind, fits Discord, pings nobody, has a headline (first line) of its own.
  for (const r of rows) {
    assert.notEqual(r.kind, 'other', `unknown message: ${r.text}\n${where}`);
    if (r.payload) {
      assert.deepEqual(overLimits(r.payload), [], `over Discord limits: ${r.title}`);
      assert.deepEqual(r.payload.allowedMentions, { parse: [] }, `${r.title} could ping`);
      assert.ok(r.text && !r.text.includes('\n') && r.text.length <= 200, `${r.title}: no one-line headline`);
    }
  }
  if (war) {
    // Alerts: each threshold once, while the war is on, with the real time left.
    const alerts = of(rows, 'alert');
    for (const a of alerts) {
      const m = S.minutesIn(a.text);
      assert.ok(m > 0 && a.at < war.end, `alert after the end: ${a.text}\n${where}`);
      assert.ok(Math.abs(m - (war.end - a.at) / MIN) <= 1, `alert says ${m}m but ${(war.end - a.at) / MIN}m were left\n${where}`);
    }
    const buckets = alerts.map((a) => bucket(S.minutesIn(a.text), WAR_ALERTS));
    assert.deepEqual(buckets, expect.alerts ?? WAR_ALERTS, `alerts by threshold\n${where}`);
    // Member reminder DMs: each threshold once, before the end.
    const dms = of(rows, 'dm-war');
    for (const d of dms) assert.ok(d.at < war.end && S.minutesIn(d.text) > 0, `reminder after the end: ${d.text}`);
    assert.deepEqual(dms.map((d) => bucket(S.minutesIn(d.text), WAR_DMS)), expect.dms ?? WAR_DMS, `reminder DMs\n${where}`);
    // Matchup: once, before battle day is two hours old. Report: once, after the end, within a day.
    const matchups = of(rows, 'matchup');
    assert.equal(matchups.length, expect.matchups ?? 1, `matchups\n${where}`);
    for (const m of matchups) assert.ok(m.at < war.start + 2 * HOUR, `matchup too late\n${where}`);
    const reports = of(rows, 'report');
    assert.equal(reports.length, expect.reports ?? 1, `reports\n${where}`);
    for (const r of reports) assert.ok(r.at >= war.end - 10 * MIN && r.at <= war.end + 24 * HOUR, `report timing\n${where}`);
    // Feed: every attack once.
    const lines = of(rows, 'feed').flatMap((f) => (f.embed?.description || '').split('\n').filter((l) => /^(⚔️|🌟|🛡️) /.test(l)));
    assert.equal(new Set(lines).size, lines.length, `an attack was posted twice in the feed\n${where}`);
    if (expect.feedAttacks != null) assert.equal(lines.length, expect.feedAttacks, `feed attacks\n${where}`);
  }
  // Owner notices: exactly what was expected (default: none, the bot fixed it by itself).
  assert.deepEqual(rows.filter((r) => r.to === 'DM owner').map((r) => r.kind), expect.owner ?? [], `owner DMs\n${where}`);
  return rows;
}

// STORIES_PRINT=1 prints each transcript (times relative to the war's end when `ref` is given).
async function story(name, { ref = null, ...setup }, run) {
  const world = S.createWorld(setup);
  try {
    await world.member();
    await run(world);
  } finally {
    if (process.env.STORIES_PRINT) console.log(`\n=== story ${name} ===\n${S.render(world, { ref }).join('\n')}`);
    await world.close();
  }
  return world;
}

// ---- (a) a full war ------------------------------------------------------------------------------

test('story a: a full war from preparation to result, posted once each, in order', async () => {
  const war = regularWar();
  await story('a', { ref: war.end, t0: MON - 10 * MIN, serve: serveWar(war) }, async (w) => {
    await w.runUntil(war.end + 3 * HOUR);
    const rows = assertStory(w, war, { feedAttacks: 6 }, 'story a');
    assert.deepEqual(rows.map((r) => r.kind), ['matchup', 'feed', 'feed', 'feed', 'feed', 'alert', 'feed', 'feed', 'alert', 'dm-war', 'alert', 'dm-war', 'report']);
    assert.match(rows.at(-1).text, /^🏆 Victory vs Night Raiders: 10★ to 9★, 79% to 70%\. 4 attacks missed\.$/);
  });
});

// ---- (b) restarts ----------------------------------------------------------------------------------

test('story b: restarts on preparation day, across the 2-hour alert and right after the 30-minute one', async () => {
  const war = regularWar();
  await story('b', { ref: war.end, t0: MON - 10 * MIN, serve: serveWar(war) }, async (w) => {
    const plan = [
      [MON + HOUR, 5 * MIN], // preparation day, after the matchup
      [war.end - 2 * HOUR - 5 * MIN, 20 * MIN], // down across the 2-hour threshold
      [war.end - 25 * MIN, 0], // right after the 30-minute alert
    ];
    await w.runUntil(war.end + 3 * HOUR, { each: async (t) => { if (plan.length && t >= plan[0][0]) await w.restart(plan.shift()[1]); } });
    const rows = assertStory(w, war, { feedAttacks: 6 }, 'story b');
    const two = of(rows, 'alert')[1];
    assert.ok(S.minutesIn(two.text) < 110, `the 2-hour alert goes out at the restart with the real time left: ${two.text}`);
  });
});

// ---- (c) Clash API down for 30 minutes ---------------------------------------------------------------

const outages = {
  'maintenance (503)': { status: 503, reason: 'inMaintenance' },
  'rate limit (429)': { status: 429, reason: 'requestThrottled' },
  'refused key (403)': { status: 403, reason: 'accessDenied.invalidIp', message: 'Invalid authorization: API key does not allow access from IP 203.0.113.9' },
  'timeout': { network: true },
};

for (const [label, failure] of Object.entries(outages)) {
  test(`story c: Clash API ${label} for 30 minutes across the 2-hour alert, then back`, async () => {
    const war = regularWar();
    const from = war.end - 2 * HOUR - 15 * MIN, to = from + 30 * MIN;
    const seen = { during: null, after: null };
    await story(`c ${label}`, { ref: war.end, t0: war.end - 14 * HOUR, serve: serveWar(war), apiDown: (t) => (t >= from && t < to ? failure : null) }, async (w) => {
      w.note(`Clash API starts failing: ${label}`);
      await w.runUntil(war.end + 2 * HOUR, {
        each: async (t) => {
          if (!seen.during && t >= from + 20 * MIN) seen.during = { hb: w.heartbeat(), poll: { ...w.app.state.lastPoll } };
          if (!seen.after && t >= to + 15 * MIN) seen.after = { hb: w.heartbeat(), poll: { ...w.app.state.lastPoll } };
        },
      });
      w.events.push({ at: from, text: `Clash API down (${label})` }, { at: to, text: 'Clash API answers again' });
      const rows = assertStory(w, war, { matchups: 0, owner: failure.status === 403 ? ['owner-problem', 'owner-fixed'] : [] }, `story c ${label}`);
      // Recovery by itself: the 2-hour alert goes out within two poll intervals of the API's return.
      const two = of(rows, 'alert')[1];
      assert.ok(two.at >= to && two.at <= to + 7 * MIN, `2-hour alert ${Math.round((two.at - to) / MIN)} min after the API came back`);
      // While down: the heartbeat (npm run health) says so and /status shows a failed poll.
      assert.equal(seen.during.hb.api, 'down');
      assert.equal(seen.during.poll.ok, false);
      assert.equal(seen.after.hb.api, 'ok');
      assert.equal(seen.after.poll.ok, true);
      if (failure.status === 403) {
        const [problem, fixed] = rows.filter((r) => r.to === 'DM owner');
        assert.match(problem.text, /refused the bot's key[\s\S]*\*\*Do this:\*\* at developer\.clashofclans\.com make a key/);
        assert.ok(problem.at - from >= 10 * MIN && problem.at - from < 15 * MIN, 'told after 10 minutes, not at the first failure');
        assert.match(fixed.text, /accepts the key again/);
        assert.ok(!problem.text.includes('story-key'), 'never the key itself');
      }
    });
  });
}

test('story c: a refused key that lasts tells the owner once, not every poll and not again after a restart', async () => {
  const war = regularWar();
  const from = war.end - 6 * HOUR;
  const failure = outages['refused key (403)'];
  await story('c2', { ref: war.end, t0: war.end - 7 * HOUR, serve: serveWar(war), apiDown: (t) => (t >= from ? failure : null) }, async (w) => {
    await w.runUntil(war.end - 3 * HOUR);
    await w.restart(0);
    await w.runUntil(war.end + HOUR);
    const owner = S.transcript(w).filter((r) => r.to === 'DM owner');
    assert.deepEqual(owner.map((r) => r.kind), ['owner-problem']);
  });
});

// ---- (d) Discord refuses sends --------------------------------------------------------------------------

test('story d: Discord rejects the 2-hour alert once and a member DM once; both go out on the next poll', async () => {
  const war = regularWar();
  let alertRefused = 0, dmRefused = 0;
  const refuse = (kind, id, payload) => {
    if (kind === 'channel' && id === S.CH.alerts && S.minutesIn(payload.content) <= 120 && S.minutesIn(payload.content) > 30 && !alertRefused++) return Object.assign(new Error('Discord 500 Internal Server Error'), { status: 500 });
    if (kind === 'dm' && id === S.MEMBER && !dmRefused++) return Object.assign(new Error('Discord 503 Service Unavailable'), { status: 503 });
    return null;
  };
  await story('d', { ref: war.end, t0: war.end - 14 * HOUR, serve: serveWar(war), refuse }, async (w) => {
    await w.runUntil(war.end + 2 * HOUR);
    const rows = assertStory(w, war, { matchups: 0 }, 'story d');
    assert.equal(alertRefused, 2, 'refused once, then delivered (the counter counts both attempts)');
    assert.equal(w.discord.refused.length, 2);
    const two = of(rows, 'alert')[1];
    assert.ok(two.at - w.discord.refused[0].at <= 3 * MIN, 'delivered on the very next poll');
  });
});

test('story d: a report channel without permission tells the owner once; the report goes out when it is fixed', async () => {
  const war = regularWar();
  const fixedAt = war.end + HOUR;
  const refuse = (kind, id, payload, t) => (kind === 'channel' && id === S.CH.reports && t < fixedAt ? Object.assign(new Error('Missing Permissions'), { code: 50013 }) : null);
  await story('d2', { ref: war.end, t0: war.end - 3 * HOUR, serve: serveWar(war), refuse }, async (w) => {
    w.events.push({ at: fixedAt, text: 'the owner gives the bot Send Messages in #war-reports' });
    await w.runUntil(war.end + 4 * HOUR);
    const rows = assertStory(w, war, { matchups: 0, owner: ['owner-problem', 'owner-fixed'] }, 'story d2');
    const [problem, fixed] = rows.filter((r) => r.to === 'DM owner');
    assert.match(problem.text, /cannot post in <#222222222222222222>: the bot lacks a permission there[\s\S]*\*\*Do this:\*\* give Clash Commander View Channel, Send Messages and Embed Links/);
    assert.ok(problem.at < war.end + 10 * MIN, 'told at the first refusal (retrying cannot fix a permission)');
    const report = of(rows, 'report')[0];
    assert.ok(report.at >= fixedAt && report.at <= fixedAt + 4 * MIN, 'report posted on the first poll after the fix');
    assert.ok(fixed.at >= fixedAt && /can post in <#222222222222222222> again/.test(fixed.text));
    assert.ok(w.discord.refused.length >= 2, 'it kept retrying quietly meanwhile');
  });
});

// ---- (e) the war vanishes, the clock jumps --------------------------------------------------------------

test('story e: the war drops out of the API for two hours on battle day, then comes back', async () => {
  const base = regularWar();
  const war = { ...base, at: (t) => (t >= base.end - 6 * HOUR && t < base.end - 4 * HOUR ? { state: 'notInWar' } : base.at(t)) };
  await story('e1', { ref: base.end, t0: MON - 10 * MIN, serve: serveWar(war) }, async (w) => {
    w.events.push({ at: base.end - 6 * HOUR, text: 'API says notInWar' }, { at: base.end - 4 * HOUR, text: 'the war is back in the API' });
    await w.runUntil(base.end + 3 * HOUR);
    assertStory(w, base, { feedAttacks: 6 }, 'story e1');
  });
});

test('story e: the war vanishes for good before its end; the report still comes, from the last data', async () => {
  const war = regularWar({ gone: MON + 47 * HOUR - 3 * HOUR }); // gone 3h before the end
  await story('e2', { ref: war.end, t0: MON - 10 * MIN, serve: serveWar(war) }, async (w) => {
    w.events.push({ at: war.end - 3 * HOUR, text: 'the war disappears from the API for good' });
    await w.runUntil(war.end + 3 * HOUR);
    // The 2-hour and 30-minute alerts cannot be sent for a war the bot cannot see; nothing else is lost.
    const rows = assertStory(w, war, { alerts: [720], dms: [], feedAttacks: 6 }, 'story e2');
    assert.match(of(rows, 'report')[0].embed.description, /from the last saved poll/);
    assert.match(of(rows, 'report')[0].text, /\(From the last poll before the war left the API\.\)$/);
  });
});

test('story e: the clock jumps forward 3 hours past the 12-hour mark, then back 1 hour after the 2-hour alert', async () => {
  const war = regularWar();
  let jumped = 0;
  await story('e3', { ref: war.end, t0: war.end - 14 * HOUR, serve: serveWar(war) }, async (w) => {
    await w.runUntil(war.end + 2 * HOUR, {
      each: async (t) => {
        if (jumped === 0 && t >= war.end - 13 * HOUR) { jumped = 1; w.jump(3 * HOUR); }
        if (jumped === 1 && t >= war.end - 110 * MIN) { jumped = 2; w.jump(-HOUR); }
      },
    });
    const rows = assertStory(w, war, { matchups: 0 }, 'story e3');
    assert.ok(S.minutesIn(of(rows, 'alert')[0].text) <= 600, 'the 12-hour alert says the real ~10 hours left');
  });
});

test('story e: started after the end while the API still says inWar: no alert, no reminder, one report', async () => {
  const base = regularWar();
  const war = { ...base, at: (t) => (t >= base.end && t < base.end + 20 * MIN ? { ...base.at(base.end - MIN), state: 'inWar' } : base.at(t)) };
  await story('e4', { ref: base.end, t0: base.end + 5 * MIN, serve: serveWar(war) }, async (w) => {
    w.note('bot starts 5 minutes after the end; the API still says inWar for 20 minutes');
    await w.runUntil(base.end + 3 * HOUR);
    assertStory(w, base, { matchups: 0, alerts: [], dms: [] }, 'story e4');
  });
});

// ---- (f) a CWL week and a raid weekend ---------------------------------------------------------------------

test('story f: two Clan War League rounds: alerts, reminders, matchups and reports for each round', async () => {
  // Bryen (the linked member) has not attacked yet in either round, so he gets both reminder DMs.
  const r1 = S.scriptedWar({ prepStart: MON, cwl: true, idle: ['#2PP0JC8'] });
  const r2base = S.scriptedWar({ prepStart: r1.start, cwl: true, idle: ['#2PP0JC8'] }); // next round's preparation runs during this round's battle day
  const r2 = { ...r2base, at: (t) => { const x = r2base.at(t); if (x.opponent) x.opponent.name = 'Dale Guard'; return x; } };
  const group = (t) => ({
    state: 'inWar', season: '2026-12',
    clans: [{ tag: '#2Q82LRL', name: 'Iron Wolves' }, { tag: '#9VUCJ02', name: 'Night Raiders' }, { tag: '#QQ8RJ2C', name: 'Dale Guard' }, { tag: '#QQ8RJ2G', name: 'Mirkwood' }],
    rounds: [{ warTags: ['#8QJ9CUV'] }, { warTags: [t >= r2.prepStart ? '#8QJ8CUV' : '#0'] }],
  });
  const serve = (name, t) => ({
    clans_2Q82LRL_currentwar: { state: 'notInWar' },
    clans_2Q82LRL_currentwar_leaguegroup: group(t),
    clanwarleagues_wars_8QJ9CUV: r1.at(t),
    clanwarleagues_wars_8QJ8CUV: t >= r2.prepStart ? r2.at(t) : null,
  })[name];
  await story('f', { ref: null, t0: MON - 10 * MIN, serve }, async (w) => {
    await w.runUntil(r2.end + 3 * HOUR);
    const rows = S.transcript(w);
    assertStory(w, null, {}, 'story f');
    // Per round: three alerts, two DMs, one matchup, one report, all saying CWL.
    for (const [round, opp] of [[r1, 'Night Raiders'], [r2, 'Dale Guard']]) {
      const mine = rows.filter((r) => r.text.includes(opp) || (r.embed?.title || '').includes(opp));
      const alerts = mine.filter((r) => r.kind === 'alert');
      assert.deepEqual(alerts.map((a) => bucket(S.minutesIn(a.text), WAR_ALERTS)), WAR_ALERTS, `${opp} alerts\n${S.render(w).join('\n')}`);
      for (const a of alerts) { assert.match(a.text, /^🚨 CWL round vs /); assert.ok(a.at < round.end); }
      const dms = mine.filter((r) => r.kind === 'dm-war');
      assert.deepEqual(dms.map((d) => bucket(S.minutesIn(d.text), WAR_DMS)), WAR_DMS, `${opp} DMs`);
      assert.ok(dms.every((d) => /left in CWL vs/.test(d.text)));
      assert.equal(mine.filter((r) => r.kind === 'matchup').length, 1, `${opp} matchup`);
      const reports = mine.filter((r) => r.kind === 'report');
      assert.equal(reports.length, 1, `${opp} report`);
      assert.match(reports[0].text, /\(CWL\)/);
      assert.ok(reports[0].at >= round.end - 10 * MIN);
    }
  });
});

test('story f: a raid weekend: two reminder DMs, then one summary on Monday', async () => {
  const FRI = Date.UTC(2026, 11, 4, 7, 0);
  const raid = S.scriptedRaid({ start: FRI });
  const serve = (name, t) => ({
    clans_2Q82LRL_currentwar: { state: 'notInWar' },
    clans_2Q82LRL_currentwar_leaguegroup: null,
    clans_2Q82LRL_capitalraidseasons: raid.at(t),
  })[name];
  await story('f2', { ref: raid.end, t0: FRI - 30 * MIN, serve }, async (w) => {
    await w.runUntil(raid.end + 26 * HOUR);
    const rows = assertStory(w, null, {}, 'story f2');
    assert.deepEqual(rows.map((r) => r.kind), ['dm-raid', 'dm-raid', 'raid-summary']);
    const [eight, ninety, summary] = rows;
    assert.ok(raid.end - eight.at <= 480 * MIN && raid.end - eight.at > 470 * MIN);
    assert.ok(raid.end - ninety.at <= 90 * MIN && raid.end - ninety.at > 80 * MIN);
    assert.ok(summary.at >= raid.end && summary.at <= raid.end + 31 * MIN);
    assert.match(summary.text, /^🏰 Raid weekend over: 612,400 capital gold looted, 4 of 5 members raided\. 2 attacks left unused\.$/);
    assert.match(summary.embed.title, /^🏰 Raid weekend results: Iron Wolves$/);
  });
});

// ---- (g) a power cut takes the Pi and the router down together -------------------------------------------

// The Pi boots in about a minute; the router takes much longer, so the bot starts again with no network,
// in the last hours of the war. The poller backs off while the network is gone, but within three hours of
// a known war end it must wait at most two poll intervals, or the 30-minute alert can be lost. That war
// end has to survive the restart: it is on disk (the tracker), not only in the poller's memory.
// Return times the old code failed: 9 and 10 lost the alert, 20 and 25 posted it 8-14 minutes late. Under
// about 6 minutes before the end the alert can be lost by design (one two-interval wait runs past the end).
for (const back of [25, 20, 10, 9]) {
  test(`story g: power cut 80 minutes before the end, Pi back first, network back ${back} min before the end: the 30-minute alert still goes out`, async () => {
    const war = regularWar();
    const from = war.end - 80 * MIN, to = war.end - back * MIN;
    await story(`g ${back}`, { ref: war.end, t0: war.end - 14 * HOUR, serve: serveWar(war), apiDown: (t) => (t >= from && t < to ? { network: true } : null) }, async (w) => {
      let cut = false;
      await w.runUntil(war.end + 2 * HOUR, { each: async (t) => { if (!cut && t >= from) { cut = true; await w.restart(3 * MIN); } } });
      w.events.push({ at: from, text: 'power cut: Pi and router off' }, { at: to, text: 'router back: network answers again' });
      const rows = S.transcript(w);
      const where = S.render(w, { ref: war.end }).join('\n');
      const alerts = of(rows, 'alert');
      const thirty = alerts.find((a) => bucket(S.minutesIn(a.text), WAR_ALERTS) === 30);
      assert.ok(thirty, `the 30-minute alert was lost\n${where}`);
      assert.ok(thirty.at >= to && thirty.at <= to + 7 * MIN, `30-minute alert ${Math.round((thirty.at - to) / MIN)} min after the network came back\n${where}`);
      assertStory(w, war, { matchups: 0, owner: of(rows, 'owner-problem').length ? rows.filter((r) => r.to === 'DM owner').map((r) => r.kind) : [] }, `story g ${back}`);
    });
  });
}

module.exports = { regularWar, serveWar, MON };
