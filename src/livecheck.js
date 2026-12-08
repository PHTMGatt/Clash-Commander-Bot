// `npm run live-check [-- --tag "#YOURTAG"]`: the read-only live test, for when the tokens are in .env.
// It only READS: it sends no message, registers nothing, changes nothing, and never prints a token.
//   1. preflight (env, data folder, command payload, both APIs accept the tokens)
//   2. Discord: which bot this token is, which servers it is in, which slash commands are registered
//   3. Clash API (with --tag): the real responses contain the fields the bot reads
//   4. is the bot running right now (fresh heartbeat)?
const { runPreflight } = require('./preflight');
const { checkHealth } = require('./health');

const DISCORD_API = 'https://discord.com/api/v10';

async function runLiveCheck({ env = process.env, tag = '', fetchImpl = fetch, out = console.log, now = Date.now() } = {}) {
  const results = [];
  const add = (level, name, detail) => { results.push({ level, name, detail }); out(`${{ ok: '✔', warn: '⚠', fail: '✖', skip: '•' }[level]} ${name}: ${detail}`); };
  const finish = () => {
    const failed = results.filter((r) => r.level === 'fail').length;
    const warned = results.filter((r) => r.level === 'warn').length;
    out(failed ? `\nLIVE CHECK FAILED: ${failed} problem(s)${warned ? `, ${warned} warning(s)` : ''}.` : `\nLIVE CHECK PASSED${warned ? ` (${warned} warning(s) to read)` : ''}. Next: the 5-minute Discord script in docs/LIVE-CHECK.md.`);
    return { ok: failed === 0, failed, warned, results };
  };

  out('— Preflight —');
  const pre = await runPreflight({ env, fetchImpl, out });
  if (!pre.ok) { add('fail', 'Preflight', 'fix the lines marked ✖ above first'); return finish(); }
  const config = require('./config').load(env);

  // ---- Discord (GET only) ----
  out('\n— Discord (read-only) —');
  const dget = async (path) => {
    const r = await fetchImpl(`${DISCORD_API}${path}`, { headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return r.json();
  };
  let appId = null;
  try {
    const app = await dget('/applications/@me');
    appId = app.id;
    const isCommander = /clash\s*commander/i.test(app.name || '');
    add(isCommander ? 'ok' : 'warn', 'Bot identity', isCommander ? `"${app.name}"` : `this token belongs to "${app.name}", not Clash Commander. Use the Clash Commander app's token`);
    const owner = app.team ? `team "${app.team.name}"` : app.owner?.username ? `"${app.owner.username}"` : 'unknown';
    add('ok', 'Bot owner (for /cleanup)', config.ownerIds.length ? `${config.ownerIds.length} id(s) from OWNER_IDS` : owner);
  } catch (e) {
    add('fail', 'Bot identity', `could not read the application (${e.message})`);
  }
  try {
    const guilds = await dget('/users/@me/guilds');
    if (!guilds.length) add('warn', 'Servers', 'the bot is in no server yet. Invite it (docs/LIVE-CHECK.md step 3)');
    else add('ok', 'Servers', `${guilds.length}: ${guilds.slice(0, 5).map((g) => g.name).join(', ')}${guilds.length > 5 ? ', …' : ''}`);
    if (config.guildId && !guilds.some((g) => g.id === config.guildId)) add('fail', 'GUILD_ID', 'the bot is not in that server. Invite it there or fix GUILD_ID');
  } catch (e) {
    add('fail', 'Servers', `could not list servers (${e.message})`);
  }
  if (appId) {
    try {
      const { definitions } = require('./commands');
      const registered = await dget(config.guildId ? `/applications/${appId}/guilds/${config.guildId}/commands` : `/applications/${appId}/commands`);
      const have = new Set(registered.map((c) => c.name));
      const want = definitions.map((d) => d.name);
      const missing = want.filter((n) => !have.has(n));
      const extra = [...have].filter((n) => !want.includes(n));
      const where = config.guildId ? 'in the GUILD_ID server' : 'globally';
      if (!registered.length) add('warn', 'Slash commands', `none registered ${where} yet. That is normal before the first \`npm start\`; the bot registers them when it starts`);
      else if (missing.length) add('warn', 'Slash commands', `${registered.length} registered ${where}, missing: ${missing.join(', ')}. Restart the bot to update them`);
      else add('ok', 'Slash commands', `all ${want.length} registered ${where}`);
      if (extra.length) add('warn', 'Old slash commands', `still registered from an earlier bot version: ${extra.join(', ')}. They disappear when the bot starts (it replaces the whole set)`);
    } catch (e) {
      add('fail', 'Slash commands', `could not read the registered commands (${e.message})`);
    }
  }

  // ---- Clash API field check (GET only) ----
  out('\n— Clash of Clans API (read-only) —');
  if (!env.COC_TOKEN) add('skip', 'Clash API', 'COC_TOKEN not set');
  else if (!tag) add('skip', 'Field check', 'skipped: run again with  -- --tag "#YOURTAG"  to check real responses');
  else {
    const { createClient } = require('./coc');
    const coc = createClient({ token: env.COC_TOKEN, fetchImpl, maxRetries: 1 });
    const has = (obj, keys) => keys.filter((k) => obj?.[k] === undefined);
    const fields = (name, obj, keys) => {
      const missing = has(obj, keys);
      add(missing.length ? 'fail' : 'ok', name, missing.length ? `the API response has no ${missing.join(', ')} (the bot reads these; tell the developer)` : `has ${keys.join(', ')}`);
    };
    const quiet = (e, what) => add(e.status === 403 ? 'warn' : e.status === 404 ? 'skip' : 'fail', what, e.status === 403 ? 'refused (private war log or key problem): that command will say so to users' : e.status === 404 ? 'nothing there right now (fine)' : `failed (HTTP ${e.status})`);
    try {
      const p = await coc.player(tag);
      fields('Player', p, ['tag', 'name', 'townHallLevel', 'trophies', 'heroes', 'troops', 'achievements']);
      const games = (p.achievements || []).find((a) => a.name === 'Games Champion');
      add(typeof games?.value === 'number' ? 'ok' : 'fail', 'Clan Games source', typeof games?.value === 'number' ? '"Games Champion" achievement present' : 'no "Games Champion" achievement: /games cannot count points');
      if (!p.clan?.tag) add('skip', 'Clan checks', `${p.name} is not in a clan`);
      else {
        try {
          const clan = await coc.clan(p.clan.tag);
          fields('Clan members (/donations)', clan.memberList?.[0], ['tag', 'name', 'donations', 'donationsReceived']);
        } catch (e) { quiet(e, 'Clan'); }
        try {
          const war = await coc.clanWar(p.clan.tag);
          if (war.state === 'notInWar') add('skip', 'War (/mywar, /calls)', 'clan is not in a regular war right now');
          else {
            fields('War (/mywar, /calls)', war, ['state', 'endTime', 'clan', 'opponent']);
            fields('War member', war.opponent?.members?.[0], ['tag', 'name', 'mapPosition', 'townhallLevel']);
            // The war feed, matchup and report read these on each attack (both sides).
            const attack = [...(war.clan?.members || []), ...(war.opponent?.members || [])].flatMap((m) => m.attacks || [])[0];
            if (attack) fields('War attack (feed, report)', attack, ['attackerTag', 'defenderTag', 'stars', 'destructionPercentage', 'order']);
            else add('skip', 'War attack (feed, report)', 'no attacks in this war yet');
          }
        } catch (e) { quiet(e, 'War (/mywar, /calls)'); }
        try {
          const group = await coc.leagueGroup(p.clan.tag);
          fields('CWL group (/cwl)', group, ['season', 'clans', 'rounds']);
        } catch (e) { quiet(e, 'CWL group (/cwl)'); }
        try {
          const season = (await coc.capitalRaids(p.clan.tag, 1))?.items?.[0];
          if (!season) add('skip', 'Raid weekend (/raids)', 'this clan has no raid weekend on record');
          else {
            fields('Raid weekend (/raids)', season, ['state', 'startTime', 'endTime', 'capitalTotalLoot', 'raidsCompleted', 'totalAttacks', 'enemyDistrictsDestroyed']);
            if (season.members?.length) fields('Raid member', season.members[0], ['tag', 'name', 'attacks', 'attackLimit', 'bonusAttackLimit', 'capitalResourcesLooted']);
            else add('skip', 'Raid member', 'nobody has raided yet this weekend');
          }
        } catch (e) { quiet(e, 'Raid weekend (/raids)'); }
      }
    } catch (e) {
      add('fail', 'Player', e.status === 404 ? `no player with tag ${tag}` : e.status === 503 ? 'the game is in maintenance; try later' : `failed (HTTP ${e.status ?? '?'})`);
    }
  }

  // ---- Is it running? ----
  out('\n— This machine —');
  const hb = checkHealth(config.dataDir, { maxAgeSeconds: config.pollSeconds * 3 + 60, now });
  if (hb.ageSeconds === null) add('skip', 'Bot process', 'not started yet on this machine (no heartbeat). Start it with: npm start');
  else if (hb.ok) add('ok', 'Bot process', `running: heartbeat ${hb.ageSeconds}s ago, ${hb.rssMb} MB memory`);
  else add('warn', 'Bot process', `last heartbeat was ${Math.round(hb.ageSeconds / 60)} minutes ago: the bot is stopped or stuck`);

  return finish();
}

if (require.main === module) {
  const i = process.argv.indexOf('--tag');
  runLiveCheck({ tag: i > -1 ? process.argv[i + 1] || '' : '' }).then((r) => process.exit(r.ok ? 0 : 1), (e) => {
    console.error(`Live check crashed: ${e.message}`);
    process.exit(2);
  });
}

module.exports = { runLiveCheck };
