// One place that turns any failure into a short message a player can act on.
// Never includes tokens, stack traces or raw API bodies.
const PROGRAM_BUGS = [TypeError, ReferenceError, RangeError, SyntaxError];

function friendlyError(e) {
  const status = e?.status;
  if (status === undefined) {
    // Our own validation errors (plain Error) are written for users; real bugs are not.
    if (!e || PROGRAM_BUGS.some((T) => e instanceof T)) return 'Something went wrong on my side. It has been logged.';
    return String(e.message || 'Something went wrong.').slice(0, 300);
  }
  if (status === 400) return String(e.message || 'That request was not valid.').slice(0, 300);
  if (status === 0) return 'Clash features are off on this bot (no API key configured).';
  if (status === 404) return 'Not found. Check the tag (in game: profile > tag under your name).';
  if (status === 403) {
    if (/accessDenied\.invalidIp/i.test(e.reason || '')) return 'The Clash API key does not allow this bot\'s IP address. The bot owner needs to make a new key.';
    if (/accessDenied/i.test(e.reason || '') && /key|auth/i.test(e.message || '')) return 'The Clash API key was refused. The bot owner needs to check it.';
    return 'The Clash API refused this. Usually the clan\'s war log is private; otherwise the bot\'s API key needs attention.';
  }
  if (status === 429) return 'Clash API is rate-limiting the bot right now. Try again in a minute.';
  if (status === 503) return 'Clash of Clans is in maintenance. Try again when the game is back up.';
  if (status === -1) return 'Could not reach the Clash API (network). Try again shortly.';
  return 'The Clash API did not answer properly. Try again shortly.';
}

module.exports = { friendlyError };
