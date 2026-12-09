// One look for every card the bot posts, and one rule: every card says where its numbers come from.
//   "auto (Clash API)"  = read from the official Clash of Clans API, nobody typed it
//   "manual input"      = typed by a member (a call name, a base call) and not checked by the game
// Original palette; no game artwork is used anywhere.
//
// The house style (every card goes through brand(); every post the bot makes by itself also gets a
// one-line `content` headline, because that line is what a phone notification shows):
//   colour   one per event kind (KIND below): war crimson, league violet, capital teal, clan gold,
//            green for good news and a healthy bot
//   title    "<emoji> <event>: <who or what>", e.g. "🚨 War ends in 1h 40m: 4 attacks left"
//   body     what happened, then when (a Discord timestamp: every member sees their own time zone),
//            then what to do; lists after that
//   footer   "Clash Commander · <section> · Data: ..." and the time the card was made
const COLOR = { gold: 0xe8a33d, iron: 0x2b2f36, league: 0x8b5cf6, war: 0xd64545, capital: 0x2fa39a, ok: 0x23a55a };
const KIND = { war: COLOR.war, league: COLOR.league, capital: COLOR.capital, clan: COLOR.gold, good: COLOR.ok, bot: COLOR.ok };
const AUTO = 'auto (Clash API)';
const MANUAL = 'manual input';

// Discord's hard limits for one message's embeds (a message over them is refused outright).
const LIMITS = { title: 256, description: 4096, fields: 25, fieldName: 256, fieldValue: 1024, footer: 2048, total: 6000, content: 2000 };

// source: 'auto' | 'manual' | 'mixed' | 'bot' (the bot's own state, e.g. /status)
function sourceLine(source = 'auto') {
  return { auto: `Data: ${AUTO}`, manual: `Data: ${MANUAL}`, mixed: `Data: ${AUTO} · calls and names: ${MANUAL}`, bot: 'Data: bot status (live)' }[source];
}

// Sets colour, the footer "Clash Commander · <section> · Data: ..." and the timestamp (when the card was
// made, or last refreshed for a standing board). Works on EmbedBuilder and plain objects.
function brand(embed, section, { color = COLOR.gold, source = 'auto', note = '', at = Date.now() } = {}) {
  const text = `Clash Commander · ${section} · ${sourceLine(source)}${note ? ` · ${note}` : ''}`.slice(0, 2048);
  if (typeof embed.setFooter === 'function') return embed.setColor(color).setFooter({ text }).setTimestamp(at);
  embed.color = color;
  embed.footer = { text };
  embed.timestamp = new Date(at).toISOString();
  return embed;
}

const auto = (label) => `${label} · auto`;
const manual = (label) => `${label} · manual`;

// A moment as Discord timestamps: "9:30 PM (in 2 hours)", shown in each reader's own time zone.
function when(ms) {
  if (!Number.isFinite(ms)) return 'unknown time';
  const s = Math.floor(ms / 1000);
  return `<t:${s}:t> (<t:${s}:R>)`;
}

// A duration as plain text for headlines ("1h 40m", "45m", "12h"). Plain on purpose: a phone
// notification may show the raw text, so the headline must read right without Discord formatting.
function span(minutes) {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  return h ? `${h}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`;
}

// The one-line headline for a post the bot makes by itself (the message `content`). No markdown, no
// mentions, no timestamps: it is what the lock screen shows.
const headline = (text) => String(text).replace(/\s+/g, ' ').trim().slice(0, 200);

// Every way a message payload breaks Discord's limits (empty array = it fits).
function overLimits(payload) {
  const out = [];
  const p = typeof payload === 'string' ? { content: payload } : payload || {};
  if (p.content && p.content.length > LIMITS.content) out.push(`content ${p.content.length} > ${LIMITS.content}`);
  let total = 0;
  (p.embeds || []).forEach((raw, i) => {
    const e = raw?.toJSON ? raw.toJSON() : raw || {};
    const fields = e.fields || [];
    const check = (what, text, max) => { const n = String(text ?? '').length; total += n; if (n > max) out.push(`embed ${i} ${what} ${n} > ${max}`); };
    check('title', e.title, LIMITS.title);
    check('description', e.description, LIMITS.description);
    check('footer', e.footer?.text, LIMITS.footer);
    if (fields.length > LIMITS.fields) out.push(`embed ${i} has ${fields.length} fields > ${LIMITS.fields}`);
    fields.forEach((f, j) => {
      check(`field ${j} name`, f.name, LIMITS.fieldName);
      check(`field ${j} value`, f.value, LIMITS.fieldValue);
      if (!String(f.name ?? '').trim() || !String(f.value ?? '').trim()) out.push(`embed ${i} field ${j} is empty`);
    });
  });
  if (total > LIMITS.total) out.push(`embeds total ${total} > ${LIMITS.total}`);
  return out;
}

module.exports = { COLOR, KIND, AUTO, MANUAL, LIMITS, brand, sourceLine, auto, manual, when, span, headline, overLimits };
