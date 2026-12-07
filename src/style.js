// One look for every card the bot posts, and one rule: every card says where its numbers come from.
//   "auto (Clash API)"  = read from the official Clash of Clans API, nobody typed it
//   "manual input"      = typed by a member (a call name, a base call) and not checked by the game
// Original palette; no game artwork is used anywhere.
const COLOR = { gold: 0xe8a33d, iron: 0x2b2f36, league: 0x8b5cf6, war: 0xd64545, capital: 0x2fa39a, ok: 0x23a55a };
const AUTO = 'auto (Clash API)';
const MANUAL = 'manual input';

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

module.exports = { COLOR, AUTO, MANUAL, brand, sourceLine, auto, manual };
