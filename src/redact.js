// Belt and braces: even if a library puts a token into an error message, it never reaches the log.
// Replaces the configured secrets (and anything shaped like a Discord token or a JWT) with "[redacted]".
const PATTERNS = [
  /[\w-]{23,28}\.[\w-]{6,7}\.[\w-]{27,}/g, // Discord bot token
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, // JWT (Clash API key)
  /Bearer\s+[\w.-]{20,}/gi,
  /Bot\s+[\w.-]{20,}/g,
];

function createRedactor(secrets = []) {
  const list = secrets.filter((s) => typeof s === 'string' && s.length >= 8);
  const scrub = (text) => {
    let out = String(text);
    for (const s of list) out = out.split(s).join('[redacted]');
    for (const p of PATTERNS) out = out.replace(p, '[redacted]');
    return out;
  };
  const clean = (arg) => {
    if (typeof arg === 'string') return scrub(arg);
    if (arg instanceof Error) return scrub(arg.stack || `${arg.name}: ${arg.message}`);
    if (arg && typeof arg === 'object') { try { return scrub(JSON.stringify(arg)); } catch { return '[object]'; } }
    return arg;
  };
  return { scrub, clean };
}

// Wrap console.log/info/warn/error in place.
function installLogRedaction(secrets, target = console) {
  const { clean } = createRedactor(secrets);
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = target[level].bind(target);
    target[level] = (...args) => original(...args.map(clean));
  }
}

module.exports = { createRedactor, installLogRedaction };
