// Read-only audit of a Discord server state (discord-builder state shape: fixture file or live GETs).
// Pure: takes the state, returns facts. Nothing here writes to Discord.
import { builder } from './clash-blueprint.mjs';

// Permissions that make a role "leadership" (it can change the server or moderate people).
export const POWER = ['ADMINISTRATOR', 'MANAGE_GUILD', 'MANAGE_ROLES', 'MANAGE_CHANNELS', 'KICK_MEMBERS', 'BAN_MEMBERS', 'MANAGE_MESSAGES', 'MANAGE_WEBHOOKS', 'MENTION_EVERYONE', 'MANAGE_THREADS'];
const TYPE = { 0: 'text', 2: 'voice', 4: 'category', 5: 'announcement', 13: 'stage', 15: 'forum' };

export async function auditState(state) {
  const { permNames } = await builder('src/discord/constants.js');
  const gid = state.guild.id;
  const roleName = (id) => (id === gid ? '@everyone' : state.roles.find((r) => r.id === id)?.name ?? `unknown role ${id}`);
  const roles = [...state.roles].sort((a, b) => (b.position ?? 0) - (a.position ?? 0)).map((r) => {
    const names = permNames(r.permissions);
    return { id: r.id, name: r.id === gid ? '@everyone' : r.name, position: r.position ?? 0, managed: Boolean(r.managed), botId: r.tags?.bot_id ?? null, power: names.filter((n) => POWER.includes(n)), permissions: names };
  });
  const describe = (c) => ({
    id: c.id, name: c.name, type: TYPE[c.type] ?? `type ${c.type}`, topic: c.topic || '',
    overwrites: (c.permission_overwrites || []).map((o) => ({ target: o.type === 1 ? `member ${o.id}` : roleName(o.id), allow: permNames(o.allow), deny: permNames(o.deny) })),
  });
  const cats = state.channels.filter((c) => c.type === 4).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const inCat = (id) => state.channels.filter((c) => c.type !== 4 && (c.parent_id ?? null) === id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map(describe);
  const tree = [{ category: null, channels: inCat(null) }, ...cats.map((c) => ({ category: describe(c), channels: inCat(c.id) }))].filter((g) => g.category || g.channels.length);

  const everyone = roles.find((r) => r.id === gid);
  const leadership = roles.filter((r) => !r.managed && r.id !== gid && r.power.length);
  const bots = roles.filter((r) => r.managed && r.botId).map((r) => ({ name: r.name, botUserId: r.botId, isThisBot: r.botId === state.botUserId, power: r.power }));
  const risks = [];
  if (everyone?.power.length) risks.push(`@everyone has ${everyone.power.join(', ')}`);
  for (const b of bots) if (b.power.includes('ADMINISTRATOR')) risks.push(`Bot "${b.name}" has Administrator`);
  for (const g of tree) for (const c of [g.category, ...g.channels].filter(Boolean)) for (const o of c.overwrites) {
    const p = o.allow.filter((n) => POWER.includes(n));
    if (o.target === '@everyone' && p.length) risks.push(`#${c.name}: @everyone is allowed ${p.join(', ')}`);
  }
  return {
    guild: state.guild, auditedBot: state.botUserId,
    counts: { roles: roles.length - 1, categories: cats.length, channels: state.channels.length - cats.length, bots: bots.length },
    leadership: leadership.map((r) => ({ name: r.name, position: r.position, power: r.power })),
    bots, everyone: everyone?.permissions ?? [], roles, tree, risks,
    limits: ['Members are not listed (the audit never reads the member list).', 'Bots are found from their managed roles; a bot with no role of its own is not seen.', 'Whether each bot is online or still works cannot be read from the API.'],
  };
}

export function formatAudit(a, { source }) {
  const L = [];
  L.push(`# Server audit: ${a.guild.name || a.guild.id}`, '', `Source: ${source}. Read-only. Guild ${a.guild.id}.`, '',
    `**${a.counts.categories}** categories, **${a.counts.channels}** channels, **${a.counts.roles}** roles, **${a.counts.bots}** bots.`, '');
  L.push('## Leadership roles (kept exactly as they are)', '');
  L.push(a.leadership.length ? a.leadership.map((r) => `- **${r.name}** (position ${r.position}): ${r.power.join(', ')}`).join('\n') : '- none found with moderation or management permissions', '');
  L.push('## Bots', '', a.bots.length ? a.bots.map((b) => `- **${b.name}**${b.isThisBot ? ' (the bot that ran this audit)' : ''}: ${b.power.length ? b.power.join(', ') : 'no management permissions'}`).join('\n') : '- none found', '');
  L.push('## @everyone can', '', a.everyone.join(', ') || 'nothing', '');
  L.push('## Channels and permission overwrites', '');
  for (const g of a.tree) {
    L.push(`### ${g.category ? g.category.name : '(no category)'}`);
    for (const o of g.category?.overwrites ?? []) L.push(`- category · ${o.target}: ${[o.allow.length ? `allow ${o.allow.join(', ')}` : '', o.deny.length ? `deny ${o.deny.join(', ')}` : ''].filter(Boolean).join('; ') || 'no change'}`);
    for (const c of g.channels) {
      L.push(`- **${c.type === 'voice' ? '🔊 ' : '#'}${c.name}** (${c.type})${c.topic ? `: ${c.topic.slice(0, 90)}` : ''}`);
      for (const o of c.overwrites) L.push(`  - ${o.target}: ${[o.allow.length ? `allow ${o.allow.join(', ')}` : '', o.deny.length ? `deny ${o.deny.join(', ')}` : ''].filter(Boolean).join('; ') || 'no change'}`);
    }
    L.push('');
  }
  L.push('## Things to look at', '', a.risks.length ? a.risks.map((r) => `- ${r}`).join('\n') : '- nothing stood out', '');
  L.push('## What this audit cannot see', '', a.limits.map((x) => `- ${x}`).join('\n'), '');
  return L.join('\n');
}
