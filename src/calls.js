// War base-call board: members claim enemy bases so two people don't hit the same one.
// Works for any clan's regular war or CWL round (the war comes from the official API).
// One board per clan per war, stored in data/calls.json. Boards of old wars expire on their own
// (only the newest MAX_BOARDS are kept); nothing else is ever removed automatically.
const { EmbedBuilder } = require('discord.js');
const { createJsonStore } = require('./store');
const { brand, COLOR } = require('./style');

const MAX_BOARDS = 30;

const boardKey = (clanTag, war) => `${clanTag}|${war.startTime || war.preparationStartTime || 'x'}`;

function createCalls(file, { log = console, now = () => Date.now() } = {}) {
  const store = createJsonStore(file, {}, { log });
  const boards = store.data;

  function trim() {
    const keys = Object.keys(boards).sort((a, b) => (boards[a]._at || 0) - (boards[b]._at || 0));
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_BOARDS))) delete boards[k];
  }

  function board(clanTag, war) {
    return boards[boardKey(clanTag, war)] || { _at: 0, calls: {} };
  }

  // account: { tag, name, discordId }. Returns the call or throws a user-facing Error (status 400).
  function claim(clanTag, war, base, account, { perAccount } = {}) {
    const no = Number(base);
    const enemy = (war.opponent?.members || []).find((m) => m.mapPosition === no);
    const fail = (msg) => { throw Object.assign(new Error(msg), { status: 400 }); };
    if (!enemy) fail(`There is no enemy base #${no} in this war (1-${(war.opponent?.members || []).length}).`);
    if (war.state === 'warEnded') fail('This war is over.');
    if (enemy.bestOpponentAttack?.stars === 3) fail(`Base #${no} is already 3-starred.`);
    const me = (war.clan?.members || []).find((m) => m.tag === account.tag);
    if (!me) fail(`${account.name} is not in this war's lineup.`);
    const key = boardKey(clanTag, war);
    const b = (boards[key] ||= { _at: now(), calls: {} });
    const held = b.calls[no];
    if (held && held.tag !== account.tag) fail(`Base #${no} is already called by **${held.name}**.`);
    const limit = perAccount ?? war.attacksPerMember ?? 1;
    const mine = Object.entries(b.calls).filter(([n, c]) => c.tag === account.tag && Number(n) !== no);
    if (mine.length >= limit) fail(`${account.name} already holds ${mine.length} call${mine.length === 1 ? '' : 's'} (bases ${mine.map(([n]) => `#${n}`).join(', ')}). /uncall one first.`);
    b.calls[no] = { tag: account.tag, name: account.name, by: account.discordId, at: now() };
    b._at = now();
    trim();
    store.save();
    return { base: no, enemy };
  }

  // Remove a call. Only the caller, or someone allowed to manage (passed as `force`), may remove it.
  function release(clanTag, war, base, { discordId, force = false } = {}) {
    const b = boards[boardKey(clanTag, war)];
    const c = b?.calls[Number(base)];
    if (!c) return { removed: false, reason: `Base #${base} has no call.` };
    if (!force && c.by !== discordId) return { removed: false, reason: `Base #${base} is called by **${c.name}**; only they (or a moderator) can remove it.` };
    delete b.calls[Number(base)];
    store.save();
    return { removed: true, call: c };
  }

  return { claim, release, board, boardKey };
}

// The board as an embed: every enemy base in map order with its call and current best result.
function callsEmbed({ war, board, isCwl = false }) {
  const enemies = [...(war.opponent?.members || [])].sort((a, b) => a.mapPosition - b.mapPosition);
  const lines = enemies.map((m) => {
    const best = m.bestOpponentAttack;
    const stars = best ? `${'★'.repeat(best.stars)}${'☆'.repeat(3 - best.stars)} ${best.destructionPercentage}%` : 'no hits';
    const c = board.calls[m.mapPosition];
    const status = best?.stars === 3 ? '✅ done' : c ? `📌 **${c.name}**` : 'open';
    return `**#${m.mapPosition}** TH${m.townhallLevel ?? '?'} ${m.name}: ${status} · ${stars}`;
  });
  const open = enemies.filter((m) => m.bestOpponentAttack?.stars !== 3 && !board.calls[m.mapPosition]).length;
  return brand(new EmbedBuilder()
    .setTitle(`📋 Base calls: ${war.clan?.name ?? 'Clan'} vs ${war.opponent?.name ?? 'Opponent'}${isCwl ? ' (CWL)' : ''}`)
    .setDescription(lines.join('\n').slice(0, 4000) || 'No enemy bases listed yet.')
    .addFields({ name: 'How to use', value: `${open} open base${open === 1 ? '' : 's'} · /call base:N to claim · /uncall base:N to free` }), 'War Room', { color: COLOR.war, source: 'mixed' });
}

module.exports = { createCalls, callsEmbed, boardKey, MAX_BOARDS };
