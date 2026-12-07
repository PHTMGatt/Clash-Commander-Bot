// Player, clan and war tags: accept "#ABC123", "%23ABC123", "abc123"; return "%23ABC123" for the API.
const VALID = /^[0289PYLQGRJCUV]{3,12}$/;

function cleanTag(raw) {
  let t = String(raw ?? '').trim();
  try { t = decodeURIComponent(t); } catch { /* a stray "%": fails the check below with a clear message */ }
  t = t.replace(/^#/, '').toUpperCase().replace(/O/g, '0');
  if (!VALID.test(t)) throw Object.assign(new Error(`"${raw}" is not a valid Clash of Clans tag`), { status: 400 });
  return t;
}
const normalizeTag = (raw) => '%23' + cleanTag(raw);
const displayTag = (raw) => '#' + cleanTag(raw);

module.exports = { normalizeTag, displayTag, cleanTag };
