// Shared fakes: a Clash API served from test/fixtures/api, a fake Discord, and fake interactions.
// Nothing here opens a network connection.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'fixtures', 'api');
const cocTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '');

function loadFixture(name, now) {
  const raw = fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8');
  return JSON.parse(raw.replace(/\{\{([+-]\d+)m\}\}/g, (_, m) => cocTime(now + Number(m) * 60e3)));
}

const fixtureName = (url) => new URL(url).pathname.replace(/^\/v1\//, '').replace(/%23/g, '').replace(/\//g, '_');

// A fetch() that answers from fixtures. `mutate(name, json)` can change a response; `fail` maps a
// fixture name to { status, reason } to simulate errors. Records every request (never the headers).
function fixtureFetch({ now = () => Date.now(), mutate = (n, j) => j, fail = {} } = {}) {
  const requests = [];
  const impl = async (url, init = {}) => {
    const name = fixtureName(url);
    requests.push({ method: init.method || 'GET', name });
    const res = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
    const f = typeof fail === 'function' ? fail(name) : fail[name];
    if (f) return res(f.status, { reason: f.reason || 'error', message: f.message || '' });
    if (!fs.existsSync(path.join(DIR, `${name}.json`))) return res(404, { reason: 'notFound' });
    return res(200, mutate(name, loadFixture(name, now())));
  };
  impl.requests = requests;
  return impl;
}

function fakeDiscord() {
  const posts = [];
  const dms = [];
  return {
    posts, dms,
    sendTo: async (channelId, payload) => { posts.push({ channelId, payload }); },
    sendDM: async (userId, content) => { dms.push({ userId, content }); },
  };
}

const flat = (x) => (typeof x === 'string' ? x : JSON.stringify(x.embeds ? x.embeds.map((e) => (e.toJSON ? e.toJSON() : e)) : x.content ?? x));

// A chat-input interaction. `text` is everything the user would see, flattened to one string.
function fakeInteraction(name, opts = {}, { userId = 'u1', sub = null, perms = [], channelId = 'chan', channel = null, guild = null } = {}) {
  const it = {
    commandName: name, user: { id: userId }, channelId, channel, guild,
    replies: [], deferred: false, replied: false, ephemeral: null,
    memberPermissions: { has: (flag) => perms.includes(flag) },
    client: { user: { id: 'bot' } },
    options: {
      getString: (k) => (typeof opts[k] === 'string' ? opts[k] : null),
      getInteger: (k) => (Number.isInteger(opts[k]) ? opts[k] : null),
      getBoolean: (k) => (typeof opts[k] === 'boolean' ? opts[k] : null),
      getSubcommand: () => sub,
    },
    deferReply: async (o = {}) => { it.deferred = true; it.ephemeral = Boolean(o.flags); },
    reply: async (x) => { it.replied = true; it.ephemeral = Boolean(x.flags); it.replies.push(x); },
    editReply: async (x) => { it.replies.push(x); },
    get text() { return it.replies.map(flat).join('\n'); },
  };
  return it;
}

module.exports = { loadFixture, fixtureFetch, fixtureName, fakeDiscord, fakeInteraction, cocTime };
