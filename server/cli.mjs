// Planning tool for the "#1 Clan" Discord. It only reads: a state file, or (with --live) GET requests
// through discord-builder's REST client, which refuses DELETE and which this tool never asks to write.
//   node server/cli.mjs audit  (--state <file> | --live) [--out <dir>]
//   node server/cli.mjs plan   (--state <file> | --live) [--json]
//   node server/cli.mjs access --state <file>     guest view AFTER the plan (simulated)
//   node server/cli.mjs blueprint
// --live needs DISCORD_BUILDER_TOKEN in the process environment (never printed, never stored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildClash, fitTo, builder, CLAN_GUILD_ID, COMMANDER_BOT_ID, BUILDER_DIR } from './clash-blueprint.mjs';
import { auditState, formatAudit } from './audit.mjs';

export async function main(argv, { env = process.env, out = console.log, err = console.error, fetchImpl } = {}) {
  const [cmd, ...rest] = argv;
  const o = {};
  for (let i = 0; i < rest.length; i += 1) {
    const k = rest[i].replace(/^--/, '');
    if (['live', 'json'].includes(k)) o[k] = true; else o[k] = rest[++i];
  }
  if (!['audit', 'plan', 'access', 'blueprint'].includes(cmd)) { err('Usage: node server/cli.mjs audit|plan|access|blueprint (--state <file> | --live) [--out dir] [--json] [--bot <user id>]'); return 2; }
  let bp = buildClash({});
  const { validateBlueprint } = await builder('src/blueprint/common.js');
  validateBlueprint(bp);
  if (cmd === 'blueprint') { out(JSON.stringify(bp, null, 2)); return 0; }

  const { loadStateFile, fetchState } = await builder('src/state.js');
  let state, source;
  if (o.live) {
    if (cmd === 'access') { err('access simulates the plan on a state file; run audit --live first, then access --state audit/clan.state.json'); return 2; }
    const { createRestClient, tokenFromEnv } = await builder('src/discord/rest.js');
    const token = tokenFromEnv(env);
    if (!token) { err('DISCORD_BUILDER_TOKEN is not set for this process (never paste the token into chat).'); return 2; }
    const client = createRestClient({ token, fetchImpl, log: (m) => err(m) });
    // GET only: hand the rest of this tool an object that has no way to write.
    state = await fetchState({ get: (p) => client.get(p) }, CLAN_GUILD_ID, []);
    source = `live GET requests, ${new Date().toISOString()}`;
  } else if (o.state) { state = loadStateFile(o.state); source = `state file ${o.state}`; } else { err('Need --state <file> or --live.'); return 2; }
  if (state.guild.id !== CLAN_GUILD_ID) { err(`That state is server ${state.guild.id}, not ${CLAN_GUILD_ID}.`); return 2; }
  // Fit the blueprint to what is really there. --bot <user id> picks the bot account that will run Clash Commander.
  if (o.bot && !/^\d{17,20}$/.test(o.bot)) { err('--bot needs a Discord user id.'); return 2; }
  const fit = fitTo(state, { botUserId: o.bot || COMMANDER_BOT_ID });
  bp = buildClash({}, { botUserId: fit.botUserId, reuseWarStatus: fit.reuseWarStatus });
  validateBlueprint(bp);
  const fitNotes = [
    fit.reuseWarStatus ? 'The server already has a war status channel: no second one is planned.' : null,
    fit.botInServer ? `Bot ${fit.botUserId} is in the server (its role sits at position ${fit.botRolePosition}); for onboarding its role must be above the new roles and below leadership.`
      : `! Bot ${fit.botUserId} is NOT in this server. Its room access is planned as a member overwrite for that id, which only works once that bot is invited. Bots here now: ${fit.bots.map((b) => `${b.name} (${b.id})`).join(', ') || 'none found'}. Use --bot <id> to plan for one of them instead.`,
  ].filter(Boolean);

  if (cmd === 'audit') {
    const a = await auditState(state);
    const md = formatAudit(a, { source });
    if (o.out) {
      mkdirSync(o.out, { recursive: true });
      writeFileSync(join(o.out, 'clan.state.json'), JSON.stringify(state, null, 1) + '\n');
      writeFileSync(join(o.out, 'clan.audit.json'), JSON.stringify(a, null, 1) + '\n');
      writeFileSync(join(o.out, 'AUDIT.md'), md + '\n');
      out(`Saved ${resolve(o.out, 'AUDIT.md')}, clan.audit.json and clan.state.json (no tokens in any of them).`);
    }
    out(md);
    return 0;
  }

  const { plan, formatPlan, requiredPermissions } = await builder('src/plan.js');
  const p = plan(bp, state);
  // Safety net on top of discord-builder's own: this blueprint may only ADD.
  const touching = p.ops.filter((x) => !['create_role', 'create_category', 'create_channel'].includes(x.op));
  if (cmd === 'plan') {
    if (o.json) out(JSON.stringify({ ...p, requiredPermissions: requiredPermissions(p), nonAdditive: touching, fit }, null, 2));
    else {
      out(formatPlan(p).replace(/^  ! The bot's own role was not found.*$/m, '  ! The builder bot (the account that would APPLY this plan) has no role of its own here, so it holds only what @everyone holds. This blueprint has no overwrites for it, so nothing is skipped; but it cannot apply until Bryen gives it Manage Roles and Manage Channels.'));
      for (const n of fitNotes) out(n);
      out(`Bot permissions this plan needs: ${requiredPermissions(p).join(', ')}`);
      out(touching.length ? `! ${touching.length} step(s) would change something that already exists: ${touching.map((x) => x.desc).join('; ')}` : 'Additive only: every step creates something new; nothing existing is changed.');
      if (p.wouldRemove.length) out('Note: "Would remove" only lists what is not in this blueprint. Nothing is ever removed; discord-builder cannot delete.');
      out('PLAN ONLY. Nothing was sent to Discord. Applying is a separate, approved step in discord-builder.');
    }
    return touching.length ? 1 : 0;
  }

  // access: apply the plan to an in-memory copy (discord-builder's own test double), then read the guest view.
  const { createFakeDiscord } = await builder('test/fake-discord.js');
  const { createRestClient } = await builder('src/discord/rest.js');
  const { applyPlan } = await builder('src/apply.js');
  const { checkAccess, formatAccess } = await builder('src/access.js');
  const fake = createFakeDiscord(JSON.parse(JSON.stringify(state)));
  const sim = createRestClient({ token: 'FAKE.simulation.not-real', fetchImpl: fake.fetchImpl, sleep: async () => {}, minSpacingMs: 0 });
  await applyPlan(p, sim, { apply: true, confirm: state.guild.id });
  const after = await fetchState(sim, state.guild.id, []);
  const r = checkAccess(bp, after);
  const text = formatAccess(r).replace(/^PASS:.*$/m, 'PASS: a guest (and Visitor, Linked or any Town Hall role alone) sees only start-here and commander among the new rooms; the War Room, CWL and Clan Capital rooms open only with Clan Member.');
  // One line per extra channel instead of one per role.
  const seen = new Set();
  const NL = String.fromCharCode(10);
  out(text.split(NL).filter((l) => { const m = /also sees "(.+?)"/.exec(l); if (!m) return true; if (seen.has(m[1])) return false; seen.add(m[1]); return true; }).map((l) => l.replace(/^  - .*? also sees /, '  - guests also see ')).join(NL));
  out('SIMULATION on a copy of the state. Nothing was sent to Discord.');
  return r.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
}
export { BUILDER_DIR };
