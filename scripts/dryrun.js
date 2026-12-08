// `npm run dryrun`: every slash command (and every subcommand) the bot registers is run once
// against the API fixtures, and what a member would see is printed. No Discord, no Clash API,
// no tokens; a throwaway data folder. Exit 0 = every registered command answered properly.
//
// It fails if a registered command is not exercised here, so a new command cannot be added
// without also being dry-run.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PermissionFlagsBits, PermissionsBitField } = require('discord.js');
const { createClient } = require('../src/coc');
const { createApp } = require('../src/app');
const { fixtureFetch, fakeDiscord, fakeInteraction } = require('../test/helpers/fakes');

const OWNER = '900000000000000001';
const TAG = '#2PP0JC8';
const SUB_COMMAND = 1;

// Every command path the definitions declare: "ping", "war status", "war alerts", ...
function commandPaths(definitions) {
  return definitions.flatMap((d) => {
    const subs = (d.options || []).filter((o) => o.type === SUB_COMMAND);
    return subs.length ? subs.map((s) => `${d.name} ${s.name}`) : [d.name];
  });
}

function fakeGuildChannel() {
  const state = { locked: null, deleted: 0 };
  const botMessages = ['m1', 'm2', 'm3'].map((id) => ({ id, author: { id: 'bot' } }));
  return {
    state,
    guild: {
      name: 'Dry Run Server',
      roles: { everyone: { id: 'everyone' } },
      members: { me: { permissions: new PermissionsBitField([PermissionFlagsBits.SendMessages, PermissionFlagsBits.ViewChannel]).bitfield, roles: { cache: [{ name: '@everyone' }, { name: 'Bots' }] }, user: { tag: 'Clash Commander#0000' } } },
    },
    channel: {
      permissionOverwrites: { edit: async (_role, perms) => { state.locked = perms.SendMessages === false; } },
      messages: { fetch: async () => ({ filter: (fn) => { const kept = botMessages.filter(fn); return { first: (n) => kept.slice(0, n) }; } }) },
      bulkDelete: async (list) => { state.deleted += list.length; return { size: list.length }; },
    },
  };
}

async function runDryRun({ out = console.log, verbose = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-dryrun-'));
  const quiet = { warn() {}, error() {}, log() {} };
  const base = Date.UTC(2026, 11, 5, 12, 0, 0); // a Saturday: raid weekend is live
  let offset = 0;
  const now = () => base + offset;
  const fetchImpl = fixtureFetch({ now: () => base });
  const config = {
    discordToken: '', cocToken: 'dry-run', clanTag: '%232Q82LRL', guildId: '', commandsChannelId: '', statusChannelId: '', statsChannelId: '',
    alertsChannelId: '111111111111111111', pollSeconds: 180, alertMinutes: [720, 120, 30], ownerIds: [OWNER], gamesSchedule: {}, dataDir,
  };
  const discord = fakeDiscord();
  const app = createApp({
    config, sendTo: discord.sendTo, sendDM: discord.sendDM, log: quiet, now,
    coc: createClient({ token: 'dry-run', clanTag: config.clanTag, fetchImpl, now, sleep: async (ms) => { offset += ms; }, minIntervalMs: 0, baseDelayMs: 1 }),
  });
  const { guild, channel, state } = fakeGuildChannel();
  const mod = { perms: [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] };

  // In the order a new member would meet them. [command path, options, expected text, who]
  const plan = [
    ['help', {}, /Start here[\s\S]*\/link/],
    ['ping', {}, /is online/],
    ['status', {}, /Clash Commander status/],
    ['link', { tag: TAG }, /Linked \*\*Bryen\*\*/],
    ['me', {}, /Bryen.*Iron Wolves/],
    ['player', { tag: TAG }, /Iron Wolves/],
    ['mywar', {}, /Attacks left: \*\*1\/2\*\*/],
    ['cwl', {}, /R1 vs Night Raiders/],
    ['warroom', {}, /Iron Wolves vs Night Raiders/],
    ['league', {}, /Clan War League 2026-12/],
    ['progress', {}, /No finished upgrades|Baseline saved/],
    ['raids', {}, /Raid weekend: Iron Wolves/],
    ['games', {}, /Clan Games/],
    ['donations', {}, /Donations this season/],
    ['call', { base: 5 }, /called base \*\*#5\*\*/],
    ['calls', {}, /Base calls: Iron Wolves vs Night Raiders/],
    ['uncall', { base: 5 }, /Freed base/],
    ['remind', { mode: 'on' }, /I will DM you/],
    ['war status', {}, /Posted in/],
    ['war matchup', {}, /Matchup: Iron Wolves vs Night Raiders/],
    ['war report', {}, /War in progress: Iron Wolves vs Night Raiders[\s\S]*MVPs/],
    ['war stats', {}, /Posted in/],
    ['war alerts', { mode: 'on' }, /\*\*ON\*\*/, mod],
    ['lockdown', {}, /Channel locked/, mod],
    ['unlock', {}, /Channel unlocked/, mod],
    ['whoami', {}, /Clash Commander#0000/, mod],
    ['panel', { kind: 'welcome' }, /Welcome card posted/],
    ['panel', { kind: 'warroom' }, /warroom board posted/],
    ['panel', { kind: 'league' }, /league board posted/],
    ['panel', { kind: 'capital' }, /capital board posted/],
    ['cleanup', {}, /Preview: this would delete 3/],
    ['cleanup', { confirm: true }, /Deleted 3/],
    ['unlink', { tag: TAG }, /Unlinked #2PP0JC8/],
  ];

  const results = [];
  const seen = new Set();
  const line = (ok, name, detail) => { results.push({ name, ok }); out(`${ok ? '✔' : '✖'} ${name}${detail ? `\n${detail}` : ''}`); };
  const show = (text) => text.split('\n').map((l) => `    │ ${l}`).join('\n');
  // Embeds are JSON in the fake; show their readable parts.
  const readable = (i) => i.replies.map((r) => {
    if (typeof r === 'string') return r;
    if (r.embeds) return r.embeds.map((e) => { const j = e.toJSON ? e.toJSON() : e; return [j.title, j.description, ...(j.fields || []).map((f) => `${f.name}: ${f.value}`), j.footer?.text].filter(Boolean).join('\n'); }).join('\n');
    return r.content ?? '';
  }).join('\n');

  try {
    await app.tick(); // one background pass first: saves the war snapshot that /war stats shows
    for (const [cmdPath, opts, expected, who = {}] of plan) {
      const [name, sub = null] = cmdPath.split(' ');
      offset += 30_000;
      const i = fakeInteraction(name, opts, { userId: OWNER, sub, guild, channel, ...who });
      let crashed = null;
      try { await app.handle(i); } catch (e) { crashed = e; }
      const text = readable(i);
      const ok = !crashed && i.replies.length > 0 && expected.test(i.text) && !/Something went wrong/.test(i.text);
      seen.add(cmdPath);
      const label = `/${cmdPath}${Object.keys(opts).length ? ` ${Object.entries(opts).map(([k, v]) => `${k}:${v}`).join(' ')}` : ''}  (${i.ephemeral ? 'only you see it' : 'public'})`;
      line(ok, label, verbose || !ok ? show(crashed ? `crashed: ${crashed.message}` : text || '(no reply)') : '');
    }

    out('\nBackground pass (what the bot does by itself every poll):');
    for (const p of discord.posts) out(show(`→ channel ${p.channelId}: ${p.payload.embeds?.[0]?.toJSON?.().title ?? JSON.stringify(p.payload).slice(0, 80)}`));
    for (const d of discord.dms) out(show(`→ DM: ${d.content}`));
    line(discord.posts.length >= 7, 'the alert poll, /war status|stats and the four /panel boards posted to channels');
    line(state.locked === false && state.deleted === 3, '/lockdown, /unlock and /cleanup acted on the (fake) channel');

    // The cards the bot posts by itself over one war, drawn from the fixture war (the real
    // functions, the fixture data): matchup at the start, a feed card, the report at the end.
    out('\nWar posts the bot makes by itself (fixture war):');
    const intel = require('../src/intel');
    const war = JSON.parse(fs.readFileSync(path.join(dataDir, 'war_snapshot.json'), 'utf8'));
    const cards = [
      ['matchup at war start', intel.matchupEmbed({ ...war, state: 'preparation' }), /Matchup: Iron Wolves vs Night Raiders/],
      ['live feed card', intel.feedEmbed(war, intel.newAttacksSince(war, 3)), /War feed: Iron Wolves vs Night Raiders[\s\S]*(fresh|cleanup)/],
      ['end-of-war report', intel.reportEmbed({ ...war, state: 'warEnded' }), /Victory: Iron Wolves vs Night Raiders[\s\S]*MVPs[\s\S]*Missed attacks/],
    ];
    for (const [label, embed, expect] of cards) {
      const t = readable({ replies: [{ embeds: [embed] }] });
      line(expect.test(t), label, verbose ? show(t) : '');
    }

    const missing = commandPaths(app.definitions).filter((p) => !seen.has(p));
    line(missing.length === 0, `every registered command was exercised (${commandPaths(app.definitions).length} command paths)`, missing.length ? show(`not exercised: ${missing.join(', ')}`) : '');
    const unknown = [...seen].filter((p) => !commandPaths(app.definitions).includes(p));
    line(unknown.length === 0, 'the dry run uses only commands the bot registers', unknown.length ? show(`not registered: ${unknown.join(', ')}`) : '');
  } catch (e) {
    line(false, `dry run crashed: ${e.stack}`);
  } finally {
    await app.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.ok).length;
  out(`\n${passed === results.length ? 'DRY RUN PASS' : 'DRY RUN FAIL'} ${passed}/${results.length} (fixtures only: nothing was sent to Discord or the Clash API)`);
  return { ok: passed === results.length, passed, total: results.length, paths: [...seen] };
}

if (require.main === module) {
  runDryRun({ verbose: !process.argv.includes('--quiet') }).then((r) => process.exit(r.ok ? 0 : 1), (e) => { console.error(e); process.exit(2); });
}

module.exports = { runDryRun, commandPaths };
