// War intelligence: turns a raw war from the official API into the things a clan actually reads.
//   - attack classification: fresh hit or cleanup, triples, stars that really counted ("new stars")
//   - the live attack feed (one batched card per poll, never a ping)
//   - the matchup at war start: Town Hall spread, hero levels, mirror plan
//   - the end-of-war report: result, MVPs, missed attacks, best defenders
// Pure functions, no Discord or API calls; works for regular wars and CWL rounds alike.
const { EmbedBuilder } = require('discord.js');
const { brand, COLOR, when, span, headline } = require('./style');
const { parseTime, remainingAttacks } = require('./war');

const at = (t) => { const d = parseTime(t); return d ? when(d.getTime()) : 'soon'; };

const starsText = (n) => `${'★'.repeat(Math.max(0, Math.min(3, n)))}${'☆'.repeat(3 - Math.max(0, Math.min(3, n)))}`;
const pct = (n) => `${Math.round(Number(n) || 0)}%`;
const clip = (lines, max = 20, room = 4000) => {
  const shown = lines.slice(0, max);
  const more = lines.length - shown.length;
  return (shown.join('\n') + (more > 0 ? `\n…and ${more} more` : '')).slice(0, room);
};

// Every attack in the war, both sides, in the order they happened, each classified:
//   fresh   = first hit on that base;      newStars = stars it added to the war score
//   triple  = 3 stars;                      thDiff   = defender TH minus attacker TH (>0 = attacking up)
function classifyAttacks(war) {
  const sides = [
    { side: 'us', attackers: war?.clan?.members || [], defenders: war?.opponent?.members || [] },
    { side: 'them', attackers: war?.opponent?.members || [], defenders: war?.clan?.members || [] },
  ];
  const raw = [];
  for (const { side, attackers, defenders } of sides) {
    const byTag = new Map(defenders.map((m) => [m.tag, m]));
    for (const m of attackers) {
      for (const a of Array.isArray(m.attacks) ? m.attacks : []) {
        const d = byTag.get(a.defenderTag) || {};
        raw.push({
          side,
          order: Number(a.order) || 0,
          attacker: { tag: m.tag, name: m.name, th: m.townhallLevel, pos: m.mapPosition },
          defender: { tag: a.defenderTag, name: d.name ?? '?', th: d.townhallLevel, pos: d.mapPosition },
          stars: Number(a.stars) || 0,
          destruction: Number(a.destructionPercentage) || 0,
        });
      }
    }
  }
  raw.sort((x, y) => x.order - y.order);
  const best = new Map(); // defender tag -> { stars, destruction } so far
  return raw.map((a) => {
    const prev = best.get(a.defender.tag);
    const fresh = !prev;
    const newStars = Math.max(0, a.stars - (prev?.stars ?? 0));
    if (!prev || a.stars > prev.stars || (a.stars === prev.stars && a.destruction > prev.destruction)) best.set(a.defender.tag, { stars: a.stars, destruction: a.destruction });
    const thDiff = a.defender.th != null && a.attacker.th != null ? a.defender.th - a.attacker.th : 0;
    return { ...a, fresh, newStars, triple: a.stars === 3, thDiff };
  });
}

function attackLabel(a) {
  if (a.triple) return a.fresh ? 'fresh triple' : 'cleanup triple';
  if (a.fresh) return a.stars ? `fresh hit, +${a.newStars}★` : 'fresh hit, no stars';
  return a.newStars ? `cleanup, +${a.newStars}★` : 'cleanup, no new stars';
}

const thTag = (th) => (th != null ? `TH${th}` : 'TH?');
const upDown = (a) => (a.thDiff > 0 ? ` · ⬆️ ${a.thDiff} TH up` : a.thDiff < 0 ? ` · ⬇️ ${-a.thDiff} TH down` : '');

// One feed line. Our attacks start with ⚔️, theirs (our defense) with 🛡️.
function feedLine(a) {
  const mark = a.side === 'us' ? (a.triple ? '🌟' : '⚔️') : '🛡️';
  const who = a.side === 'us'
    ? `**${a.attacker.name}** (#${a.attacker.pos ?? '?'} ${thTag(a.attacker.th)}) → #${a.defender.pos ?? '?'} ${a.defender.name} (${thTag(a.defender.th)})`
    : `${a.attacker.name} (${thTag(a.attacker.th)}) hit our #${a.defender.pos ?? '?'} **${a.defender.name}** (${thTag(a.defender.th)})`;
  return `${mark} ${who}: ${starsText(a.stars)} ${pct(a.destruction)} · ${attackLabel(a)}${upDown(a)}`;
}

// The attacks after `sinceOrder` (the last one already posted).
function newAttacksSince(war, sinceOrder = 0) {
  return classifyAttacks(war).filter((a) => a.order > sinceOrder);
}

const maxOrder = (war) => classifyAttacks(war).reduce((m, a) => Math.max(m, a.order), 0);

function scoreLine(war) {
  return `${war.clan?.name ?? 'Us'} **${war.clan?.stars ?? 0}★** ${pct(war.clan?.destructionPercentage)} · ${war.opponent?.name ?? 'Them'} **${war.opponent?.stars ?? 0}★** ${pct(war.opponent?.destructionPercentage)}`;
}

// The batched feed card for one poll's new attacks.
function feedEmbed(war, attacks) {
  const ours = attacks.filter((a) => a.side === 'us');
  const triples = ours.filter((a) => a.triple).length;
  const e = new EmbedBuilder()
    .setTitle(`⚔️ ${war.isCwl ? 'CWL ' : ''}War feed: ${war.clan?.name ?? 'Us'} vs ${war.opponent?.name ?? 'Them'}`)
    .setDescription(`${scoreLine(war)}\n${war.state === 'inWar' ? `Ends ${at(war.endTime)}` : 'War over'}\n\n${clip(attacks.map(feedLine), 15, 3600)}`);
  if (ours.length > 1 || triples) e.addFields({ name: 'This update', value: `${ours.length} attack${ours.length === 1 ? '' : 's'} by us · ${triples} triple${triples === 1 ? '' : 's'} · ${attacks.length - ours.length} against us`, inline: false });
  return brand(e, 'War Feed', { color: COLOR.war });
}

// Feed headline: one attack reads as the attack itself; a batch as a count. Always the score.
function feedHeadline(war, attacks) {
  const score = `score ${war.clan?.stars ?? 0}★ to ${war.opponent?.stars ?? 0}★`;
  if (attacks.length === 1) {
    const [a] = attacks;
    const who = a.side === 'us' ? `${a.attacker.name} ${a.stars}★ ${pct(a.destruction)} on #${a.defender.pos ?? '?'}` : `${a.attacker.name} hit our #${a.defender.pos ?? '?'} for ${a.stars}★ ${pct(a.destruction)}`;
    return headline(`${a.side === 'us' ? (a.triple ? '🌟' : '⚔️') : '🛡️'} ${who} (${attackLabel(a)}) · ${score}`);
  }
  const ours = attacks.filter((a) => a.side === 'us');
  const triples = ours.filter((a) => a.triple).length;
  const theirs = attacks.length - ours.length;
  const parts = [];
  if (ours.length) parts.push(`${ours.length} by us${triples ? ` (${triples} triple${triples === 1 ? '' : 's'})` : ''}`);
  if (theirs) parts.push(`${theirs} against us`);
  return headline(`⚔️ ${attacks.length} new attacks vs ${war.opponent?.name ?? 'them'}: ${parts.join(', ')} · ${score}`);
}

// --- Matchup (war start) -------------------------------------------------------------------------

function thSpread(members = []) {
  const n = new Map();
  for (const m of members) n.set(m.townhallLevel ?? 0, (n.get(m.townhallLevel ?? 0) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[0] - a[0]).map(([th, c]) => `TH${th || '?'}×${c}`).join(' · ') || 'none';
}
const avgTh = (members = []) => (members.length ? members.reduce((s, m) => s + (m.townhallLevel || 0), 0) / members.length : 0);

// Mirror plan: everyone takes their mirror, unless the mirror is a higher Town Hall; then the best
// open base at or below their own TH (lowest map number not already planned). Simple and explainable,
// a starting point for the war planner, not an order.
function mirrorPlan(war) {
  const ours = [...(war.clan?.members || [])].sort((a, b) => a.mapPosition - b.mapPosition);
  const theirs = [...(war.opponent?.members || [])].sort((a, b) => a.mapPosition - b.mapPosition);
  const byPos = new Map(theirs.map((m) => [m.mapPosition, m]));
  const taken = new Set();
  const plan = [];
  // First pass: every mirror that is not a TH up.
  for (const m of ours) {
    const mirror = byPos.get(m.mapPosition);
    if (mirror && (mirror.townhallLevel ?? 0) <= (m.townhallLevel ?? 0)) { taken.add(mirror.mapPosition); plan.push({ us: m, target: mirror, kind: 'mirror' }); } else plan.push({ us: m, target: null, mirror });
  }
  // Second pass: the ones whose mirror is a TH up dip to the best open base they can take.
  for (const p of plan) {
    if (p.target) continue;
    const alt = theirs.find((t) => !taken.has(t.mapPosition) && (t.townhallLevel ?? 0) <= (p.us.townhallLevel ?? 0));
    if (alt) { taken.add(alt.mapPosition); p.target = alt; p.kind = 'dip'; } else { p.target = p.mirror || null; p.kind = 'up'; }
  }
  return plan;
}

// heroes (optional): { [tag]: total home-hero levels } for members whose profile was read.
function heroTotals(members = [], heroes = {}) {
  const known = members.filter((m) => typeof heroes[m.tag] === 'number');
  return { total: known.reduce((s, m) => s + heroes[m.tag], 0), known: known.length, of: members.length };
}

function matchupEmbed(war, { heroes = null } = {}) {
  const ours = war.clan?.members || [];
  const theirs = war.opponent?.members || [];
  const byPos = new Map(theirs.map((m) => [m.mapPosition, m]));
  let higher = 0, equal = 0, lower = 0;
  for (const m of ours) {
    const t = byPos.get(m.mapPosition);
    if (!t) continue;
    const d = (m.townhallLevel ?? 0) - (t.townhallLevel ?? 0);
    if (d > 0) higher += 1; else if (d < 0) lower += 1; else equal += 1;
  }
  const a = avgTh(ours), b = avgTh(theirs);
  const lean = Math.abs(a - b) < 0.15 ? 'Even on Town Halls.' : a > b ? `We are stronger on paper (avg TH ${a.toFixed(1)} vs ${b.toFixed(1)}).` : `They are stronger on paper (avg TH ${b.toFixed(1)} vs ${a.toFixed(1)}).`;
  const e = new EmbedBuilder()
    .setTitle(`⚔️ ${war.isCwl ? 'CWL ' : ''}Matchup: ${war.clan?.name ?? 'Us'} vs ${war.opponent?.name ?? 'Them'} (${ours.length}v${theirs.length})`)
    .setDescription(`${war.state === 'preparation' ? `**Preparation day.** Battle starts ${at(war.startTime)}.` : `**Battle day.** Ends ${at(war.endTime)}.`}\n${lean}\n**Do now:** check your first hit below, then claim it with /call.`)
    .addFields(
      { name: `${war.clan?.name ?? 'Us'}`, value: thSpread(ours).slice(0, 1024), inline: true },
      { name: `${war.opponent?.name ?? 'Them'}`, value: thSpread(theirs).slice(0, 1024), inline: true },
      { name: 'Mirrors by Town Hall', value: `${higher} we out-TH · ${equal} even · ${lower} they out-TH`, inline: false },
    );
  if (heroes) {
    const h1 = heroTotals(ours, heroes), h2 = heroTotals(theirs, heroes);
    if (h1.known && h2.known) {
      const avg1 = h1.total / h1.known, avg2 = h2.total / h2.known;
      e.addFields({ name: 'Heroes (avg total levels per player)', value: `${war.clan?.name ?? 'Us'} ${avg1.toFixed(0)} · ${war.opponent?.name ?? 'Them'} ${avg2.toFixed(0)}${avg1 - avg2 >= 10 ? ' · our heroes are ahead' : avg2 - avg1 >= 10 ? ' · their heroes are ahead' : ''}${h1.known < h1.of || h2.known < h2.of ? ` (read ${h1.known + h2.known} of ${h1.of + h2.of} profiles)` : ''}` });
    }
  }
  const plan = mirrorPlan(war);
  const lines = plan.map((p) => {
    const t = p.target;
    if (!t) return `#${p.us.mapPosition} ${p.us.name} (${thTag(p.us.townhallLevel)}): no base listed`;
    const mark = p.kind === 'mirror' ? '' : p.kind === 'dip' ? ' · dip (mirror is a TH up)' : ' · ⚠️ TH up, no open base at their TH';
    return `#${p.us.mapPosition} ${p.us.name} (${thTag(p.us.townhallLevel)}) → #${t.mapPosition} ${thTag(t.townhallLevel)}${mark}`;
  });
  e.addFields({ name: 'Suggested first hits (mirror unless it is a TH up)', value: clip(lines, 15, 1024) });
  return brand(e, 'War Room', { color: COLOR.war, note: 'suggestions only: the war planner decides' });
}

function matchupHeadline(war, now = Date.now()) {
  const n = `${(war.clan?.members || []).length}v${(war.opponent?.members || []).length}`;
  const what = war.isCwl ? 'CWL round' : 'war';
  const start = parseTime(war.startTime)?.getTime(), end = parseTime(war.endTime)?.getTime();
  const timing = war.state === 'preparation'
    ? (start && start > now ? `battle starts in ${span((start - now) / 60000)}` : 'battle starts now')
    : (end ? `battle day, ends in ${span((end - now) / 60000)}` : 'battle day');
  return headline(`⚔️ New ${what} vs ${war.opponent?.name ?? 'an opponent'} (${n}): ${timing}. Check your first hit and /call it.`);
}

// --- End-of-war report ---------------------------------------------------------------------------

function result(war) {
  const us = war.clan?.stars ?? 0, them = war.opponent?.stars ?? 0;
  const dUs = Number(war.clan?.destructionPercentage) || 0, dThem = Number(war.opponent?.destructionPercentage) || 0;
  if (us !== them) return us > them ? 'win' : 'loss';
  if (dUs !== dThem) return dUs > dThem ? 'win' : 'loss';
  return 'tie';
}

// Our attackers ranked by what they added: new stars, then destruction, then triples.
function mvps(war) {
  const by = new Map();
  for (const a of classifyAttacks(war).filter((x) => x.side === 'us')) {
    const p = by.get(a.attacker.tag) || { name: a.attacker.name, newStars: 0, stars: 0, destruction: 0, attacks: 0, triples: 0, up: 0 };
    p.newStars += a.newStars; p.stars += a.stars; p.destruction += a.destruction; p.attacks += 1;
    if (a.triple) p.triples += 1;
    if (a.triple && a.thDiff > 0) p.up += 1;
    by.set(a.attacker.tag, p);
  }
  return [...by.values()].sort((x, y) => y.newStars - x.newStars || y.destruction / y.attacks - x.destruction / x.attacks || y.triples - x.triples || x.name.localeCompare(y.name));
}

// Our bases that held: attacked at least once and gave up at most one star.
function defenders(war) {
  const by = new Map();
  for (const a of classifyAttacks(war).filter((x) => x.side === 'them')) {
    const d = by.get(a.defender.tag) || { name: a.defender.name, pos: a.defender.pos, hits: 0, best: 0 };
    d.hits += 1; d.best = Math.max(d.best, a.stars);
    by.set(a.defender.tag, d);
  }
  return [...by.values()].filter((d) => d.best <= 1).sort((x, y) => y.hits - x.hits || x.best - y.best || (x.pos ?? 99) - (y.pos ?? 99));
}

function reportEmbed(war, { final = true } = {}) {
  const r = result(war);
  const all = classifyAttacks(war);
  const ours = all.filter((a) => a.side === 'us');
  const theirs = all.filter((a) => a.side === 'them');
  const { apm, remaining, total } = remainingAttacks(war);
  const possible = (war.clan?.members || []).length * apm;
  const ended = war.state === 'warEnded';
  const head = ended ? { win: '🏆 Victory', loss: '❌ Defeat', tie: '🤝 Tie' }[r] : '⏳ War in progress';
  const e = new EmbedBuilder()
    .setTitle(`${head}: ${war.clan?.name ?? 'Us'} vs ${war.opponent?.name ?? 'Them'}${war.isCwl ? ' (CWL)' : ''}`)
    .setDescription(`${scoreLine(war)}\n${ended ? `Ended ${at(war.endTime)}` : `Ends ${at(war.endTime)}`}${final ? '' : ' · from the last saved poll'}`)
    .addFields(
      { name: 'Attacks used', value: `${ours.length} of ${possible}`, inline: true },
      { name: 'Triples', value: `${ours.filter((a) => a.triple).length} by us · ${theirs.filter((a) => a.triple).length} by them`, inline: true },
      { name: 'Fresh-hit triple rate', value: (() => { const f = ours.filter((a) => a.fresh); return f.length ? `${Math.round((100 * f.filter((a) => a.triple).length) / f.length)}% of ${f.length}` : '-'; })(), inline: true },
    );
  const top = mvps(war).slice(0, 3);
  if (top.length) {
    const medal = ['🥇', '🥈', '🥉'];
    e.addFields({ name: 'MVPs', value: top.map((p, i) => `${medal[i]} **${p.name}**: ${p.newStars} new ★ from ${p.attacks} (${p.triples} triple${p.triples === 1 ? '' : 's'}${p.up ? `, ${p.up} up a TH` : ''}, avg ${pct(p.destruction / p.attacks)})`).join('\n').slice(0, 1024) });
  }
  const held = defenders(war).slice(0, 3);
  if (held.length) e.addFields({ name: 'Best defenses', value: held.map((d) => `🛡️ #${d.pos ?? '?'} **${d.name}**: held ${d.hits} attack${d.hits === 1 ? '' : 's'} to ${d.best}★`).join('\n').slice(0, 1024) });
  e.addFields({
    name: ended ? `Missed attacks (${total})` : `Still to attack (${total})`,
    value: remaining.length ? clip(remaining.map((x) => `• ${x.name}: ${x.left}`), 20, 1024) : (ended ? '✅ Nobody missed an attack.' : '✅ Everyone has attacked.'),
  });
  return brand(e, 'War Report', { color: r === 'win' && ended ? COLOR.ok : COLOR.war });
}

function reportHeadline(war, { final = true } = {}) {
  const r = result(war);
  const { total } = remainingAttacks(war);
  const head = { win: '🏆 Victory', loss: '❌ Defeat', tie: '🤝 Tie' }[r];
  return headline(`${head} vs ${war.opponent?.name ?? 'the opponent'}${war.isCwl ? ' (CWL)' : ''}: ${war.clan?.stars ?? 0}★ to ${war.opponent?.stars ?? 0}★, ${pct(war.clan?.destructionPercentage)} to ${pct(war.opponent?.destructionPercentage)}. ${total ? `${total} attack${total === 1 ? '' : 's'} missed.` : 'No attacks missed.'}${final ? '' : ' (From the last poll before the war left the API.)'}`);
}

module.exports = { classifyAttacks, attackLabel, feedLine, feedEmbed, feedHeadline, newAttacksSince, maxOrder, mirrorPlan, matchupEmbed, matchupHeadline, thSpread, result, mvps, defenders, reportEmbed, reportHeadline, starsText };
