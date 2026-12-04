// Minimal Clash of Clans API client (built-in fetch, no extra dependency). Official API only:
// https://developer.clashofclans.com. Keys are locked to the public IP(s) you register.
const BASE = 'https://api.clashofclans.com/v1';
const { normalizeTag } = require('./tags');

function createClient({ token, clanTag, fetchImpl = fetch }) {
  async function call(path, init = {}) {
    if (!token) throw Object.assign(new Error('COC_TOKEN is not set'), { status: 0 });
    const res = await fetchImpl(`${BASE}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw Object.assign(new Error(`CoC API ${res.status}: ${text.slice(0, 160)}`), { status: res.status });
    }
    return res.json();
  }
  const enc = (tag) => normalizeTag(tag);
  return {
    // Home clan war (optional CLAN_TAG): kept for the channel alerts.
    async currentWar() {
      if (!clanTag) throw Object.assign(new Error('CLAN_TAG is not set'), { status: 0 });
      return call(`/clans/${clanTag}/currentwar`);
    },
    player: (tag) => call(`/players/${enc(tag)}`),
    clan: (tag) => call(`/clans/${enc(tag)}`),
    clanWar: (tag) => call(`/clans/${enc(tag)}/currentwar`),
    leagueGroup: (tag) => call(`/clans/${enc(tag)}/currentwar/leaguegroup`),
    cwlWar: (warTag) => call(`/clanwarleagues/wars/${enc(warTag)}`),
    // Proves the Discord user owns the account: the one-time API token from in-game Settings > More Settings.
    verifyToken: (tag, apiToken) => call(`/players/${enc(tag)}/verifytoken`, { method: 'POST', body: JSON.stringify({ token: String(apiToken) }) }),
  };
}

module.exports = { createClient };
