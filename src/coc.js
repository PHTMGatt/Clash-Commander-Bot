// Clash of Clans API client (built-in fetch, no extra dependency). Official API only:
// https://developer.clashofclans.com. Keys are locked to the public IP(s) you register.
//
// Reliability on a 24/7 Pi:
// - a request queue: at most `concurrency` calls in flight and `minIntervalMs` between starts,
//   well under the per-key limit, so a busy reminder pass can't trip 429s;
// - retries with exponential backoff + jitter on 429 (honouring Retry-After), 5xx, timeouts and
//   network errors; never on 400/403/404 (those won't change by retrying);
// - maintenance (503 "inMaintenance"): fail fast for `maintenanceBackoffMs` instead of hammering;
// - a short GET cache so the same clan/war isn't fetched twice in one pass;
// - errors carry { status, reason } and never contain the token.
const BASE = 'https://api.clashofclans.com/v1';
const { normalizeTag } = require('./tags');

class ApiError extends Error {
  constructor(message, { status, reason = '', retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
    this.maintenance = status === 503;
  }
}

const MAX_CACHE = 200;

const RETRYABLE = (status) => status === 429 || status === 500 || status === 502 || status === 504 || status === -1;

function createClient({
  token,
  clanTag,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  random = Math.random,
  concurrency = 4,
  minIntervalMs = 60, // <= ~16 requests/s
  maxRetries = 3,
  baseDelayMs = 500,
  timeoutMs = 10000,
  cacheTtlMs = 20000,
  maintenanceBackoffMs = 60000,
} = {}) {
  const health = { calls: 0, failures: 0, retries: 0, lastOkAt: 0, lastError: null, maintenanceUntil: 0 };
  const cache = new Map(); // path -> { at, value }
  const inflight = new Map(); // path -> promise (dedupes identical concurrent GETs)
  let active = 0;
  let lastStart = 0;
  const waiters = [];

  async function slot() {
    // A finished request hands its slot straight to the next waiter (see release), so the count
    // can never go over `concurrency`.
    if (active >= concurrency) await new Promise((r) => waiters.push(r));
    else active += 1;
    const wait = lastStart + minIntervalMs - now();
    lastStart = Math.max(now(), lastStart + minIntervalMs);
    if (wait > 0) await sleep(wait);
  }
  function release() {
    const next = waiters.shift();
    if (next) next();
    else active -= 1;
  }

  async function once(path, init) {
    let res;
    try {
      res = await fetchImpl(`${BASE}${path}`, {
        ...init,
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new ApiError(`Clash API unreachable (${e.name === 'TimeoutError' ? 'timeout' : 'network error'})`, { status: -1, reason: 'network' });
    }
    if (res.ok) return res.json();
    let body = {};
    try { body = JSON.parse(await res.text()); } catch { /* not JSON */ }
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    const reason = typeof body.reason === 'string' ? body.reason : '';
    const detail = typeof body.message === 'string' ? `: ${body.message.slice(0, 120)}` : '';
    throw new ApiError(`Clash API ${res.status}${reason ? ` ${reason}` : ''}${detail}`, {
      status: res.status,
      reason,
      retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0,
    });
  }

  async function call(path, init = {}) {
    if (!token) throw new ApiError('COC_TOKEN is not set', { status: 0, reason: 'notConfigured' });
    if (health.maintenanceUntil > now()) throw new ApiError('Clash of Clans is in maintenance', { status: 503, reason: 'inMaintenance' });
    for (let attempt = 0; ; attempt += 1) {
      await slot();
      health.calls += 1;
      let delay;
      try {
        const value = await once(path, init);
        health.lastOkAt = now();
        health.maintenanceUntil = 0;
        return value;
      } catch (e) {
        health.failures += 1;
        health.lastError = { at: now(), status: e.status, reason: e.reason };
        if (e.status === 503) {
          health.maintenanceUntil = now() + maintenanceBackoffMs;
          throw e;
        }
        if (!RETRYABLE(e.status) || attempt >= maxRetries) throw e;
        health.retries += 1;
        const backoff = baseDelayMs * 2 ** attempt;
        delay = Math.max(e.retryAfterMs, backoff + Math.floor((random() * backoff) / 2));
      } finally {
        release(); // never hold a slot while backing off
      }
      await sleep(delay);
    }
  }

  // Cached, de-duplicated GET.
  function get(path, { ttl = cacheTtlMs } = {}) {
    const hit = cache.get(path);
    if (hit && now() - hit.at < ttl) return Promise.resolve(hit.value);
    if (inflight.has(path)) return inflight.get(path);
    const p = call(path)
      .then((value) => {
        cache.set(path, { at: now(), value });
        // Bounded memory on a Pi: drop expired entries once the map grows, then cap it outright
        // (oldest first). A league week touches ~30 wars; nothing is kept longer than its TTL needs.
        if (cache.size > MAX_CACHE / 2) for (const [k, v] of cache) if (now() - v.at >= cacheTtlMs) cache.delete(k);
        while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
        return value;
      })
      .finally(() => inflight.delete(path));
    inflight.set(path, p);
    return p;
  }

  const enc = (tag) => normalizeTag(tag);
  return {
    // Home clan war (optional CLAN_TAG): kept for the channel alerts. Not cached: alerts need fresh data.
    async currentWar() {
      if (!clanTag) throw new ApiError('CLAN_TAG is not set', { status: 0, reason: 'notConfigured' });
      return get(`/clans/${clanTag}/currentwar`, { ttl: 0 });
    },
    player: (tag) => get(`/players/${enc(tag)}`),
    clan: (tag) => get(`/clans/${enc(tag)}`),
    clanWar: (tag) => get(`/clans/${enc(tag)}/currentwar`),
    leagueGroup: (tag) => get(`/clans/${enc(tag)}/currentwar/leaguegroup`),
    cwlWar: (warTag) => get(`/clanwarleagues/wars/${enc(warTag)}`),
    // Clan Capital raid weekends, newest first.
    capitalRaids: (tag, limit = 2) => get(`/clans/${enc(tag)}/capitalraidseasons?limit=${Number(limit) || 2}`),
    // Cheapest authenticated call: used by `npm run preflight` to prove the key and its IP work.
    ping: () => call('/locations?limit=1'),
    // Proves the Discord user owns the account: the one-time API token from in-game Settings > More Settings.
    // Never cached, never retried after a 4xx, never logged.
    verifyToken: (tag, apiToken) => call(`/players/${enc(tag)}/verifytoken`, { method: 'POST', body: JSON.stringify({ token: String(apiToken) }) }),
    health: () => ({ ...health, maintenance: health.maintenanceUntil > now() }),
    clearCache: () => cache.clear(),
    cacheSize: () => cache.size,
  };
}

module.exports = { createClient, ApiError, BASE };
