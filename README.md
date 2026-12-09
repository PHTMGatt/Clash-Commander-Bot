# Clash Commander

[![CI](https://github.com/PHTMGatt/Clash-Commander-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/PHTMGatt/Clash-Commander-Bot/actions/workflows/ci.yml)

**Clash Commander** is a Discord bot for competitive Clash of Clans players. It follows **you**, not one clan. Link your account, and it keeps working whichever clan you're in today. It shows your war and Clan War League attacks, DMs you before a war ends if you still have attacks, and tracks what you've upgraded.

It also keeps War Oracle's home-clan tools (war status, threshold alerts and channel safety commands), and it's the single Clash bot. It absorbed War Oracle and the original Clash Commander; see [MERGE.md](MERGE.md).

It uses the official Clash of Clans API only ([developer.clashofclans.com](https://developer.clashofclans.com)). No scraping, and no data or artwork from other servers.

## Status

Branch `sprint/clash-glance-1209`, 2026-12-09 (draft pull request, not merged, not on the Pi):

- `npm test`: 158/158 pass (stubs and fixtures, no network), including 15 whole-story runs of the real bot with a fake clock (`test/stories.test.js`).
- `npm run smoke`: 39/39. The whole bot minus Discord's gateway against API fixtures: the alert and reminder loop, a restart, owner gates, maintenance and bad-key handling.
- `npm run dryrun`: 45/45. Every one of the 29 command paths is run once and its reply printed, plus every post the bot makes by itself (headline line and card) and the owner notices.
- `npm run preflight` and `npm run live-check` are ready for when the tokens are in `.env`; both are tested against stubs only.
- **Not done yet:** no run against real Discord or the live Clash API, nothing run on a Pi, Docker image not built. The API fixtures are hand-built to the documented format; `npm run live-check -- --tag "#TAG"` is what confirms them against the real API.

**Going live: [docs/LIVE-CHECK.md](docs/LIVE-CHECK.md)** (what it needs, the read-only check, and a 5-minute Discord script).

## What's new (2026-12-09, branch `sprint/clash-glance-1209`)

- **Readable at a glance.** Every post the bot makes by itself starts with one plain line that says what happened, when and what to do; that line is what a phone notification shows. Example: `🚨 War vs Night Raiders ends in 1h 40m: 4 attacks left (3 members). Attack now.` The card below it follows one pattern (see `src/style.js`): `<emoji> <event>: <who>`, then the time as a Discord timestamp (each member sees their own time zone), then **Do now**, then the lists.
- **Alerts tell the real time left**, not the threshold that triggered them (a late poll used to say "120m left" with 40 minutes to go).
- **Nothing after its moment:** no alert and no reminder DM once the war is over by the clock (the API can still say `inWar` for a moment), no "ends in -1h -5m"; a matchup that could not go out in time is dropped two hours into battle day.
- **Owner notices:** what the bot cannot fix by itself (a refused API key for 10 minutes, no answer from the API for 45 minutes, a private war log, a channel it is not allowed to post in) is sent to the bot owner **once** by DM with the next step, and once more when it works again. Maintenance and rate limits fix themselves and are not reported.
- **Faster recovery near the end of a war:** in the last 3 hours the outage backoff is capped at two poll intervals, so the 30-minute alert is not lost to a 15-minute wait; a rate limit that outlasts the client's retries now pauses the other jobs like any outage.
- **Whole-story tests** (`test/stories.test.js`): a full war, restarts, a 30-minute Clash API outage (503, 429, 403, timeout), Discord refusing sends, a war that vanishes, clock jumps, a CWL week and a raid weekend, run through the real bot with a fake clock. `STORIES_PRINT=1 node --test test/stories.test.js` prints what would be posted, minute by minute.

## What's new (2026-12-07)

- **War intelligence for the home clan** (regular wars and CWL rounds): a **matchup** card at war start (Town Hall spread, hero levels, a mirror plan that never sends anyone up a Town Hall), an optional **live attack feed** (one card per poll: stars, destruction, fresh hit or cleanup, triples, attacking up or down) and an **end-of-war report** (result, MVPs by stars that really counted, best defenses, missed attacks). On demand: `/war matchup`, `/war report`.
- **CWL in the home-clan tools:** during league week the threshold alerts, `/war status`, the snapshot and the war posts follow the live league round (before, `/currentwar` said "not in war" all week).
- **Raid weekend summary** posted once after each weekend: loot, top raiders, attacks left unused, members who never raided.
- **`/help`** grouped by what each command is for; command descriptions rewritten; **autocomplete** for your own linked accounts on every personal `tag` option.
- **Safer linking:** one Discord member per Clash account. A tag someone else holds can only be moved with the in-game API token (proof of ownership today), in `/link` and in onboarding.
- **Reminder DMs** show the end time as Discord timestamps, so every member sees it in their own time zone.
- **24/7:** poll backoff after repeated API outages (max 15 minutes) and no reminder/board calls while the API is down for everyone; a gateway watchdog restarts the process if Discord stays disconnected for 15 minutes; the heartbeat records the Discord and API state and `npm run health` fails when Discord has been down for 10 minutes; the API response cache is capped at 200 entries.
- **Alerts off** (`/war alerts mode:off`) now keeps polling so `/status` stays true; it silences every automatic channel post (alerts, matchup, feed, reports).

## Player companion (works in any clan)

| Command | What it does |
| --- | --- |
| `/link tag:#TAG [api_token]` | Links your account (up to 5). With the in-game API token (Settings > More Settings), the account is marked **verified** |
| `/unlink tag` | Removes a link |
| `/me` | Your linked accounts: TH, trophies, current clan |
| `/player tag` | Any player's profile: TH, trophies, war stars, heroes, donations, war preference |
| `/mywar [tag]` | Your current war **or CWL round**: attacks left, stars, average destruction, time left, score |
| `/cwl [tag]` | Your league so far: result and your stars each round, missed attacks, lineup count |
| `/progress [tag]` | Upgrades finished since your last check (TH, heroes, equipment, troops, spells) |
| `/raids [tag]` | Clan Capital raid weekend for your clan: loot, raids, top raiders, your attacks, and who still has attacks (including members who have not started) |
| `/games [tag]` | Clan Games points this event, for you and for linked clanmates (see below) |
| `/donations [tag]` | Season donation leaderboard for your clan: given, received, ratio, your rank |
| `/call base:N`, `/uncall base:N`, `/calls` | Base-call board for your current war or CWL round. One caller per base, as many calls as you have attacks. `/calls` is posted for everyone |
| `/remind mode:on\|off` | DMs you 2h and 30m before a war or CWL round ends, and 8h and 90m before raid weekend ends, if you still have attacks. One DM per threshold, and it survives restarts |

`/help` lists every command by group. On every `tag` option that means one of *your* accounts, Discord suggests your linked accounts by name as you type (you can still type any tag).

Replies are ephemeral (only you see them), except `/calls`, which is a board for the clan. The data stored is public game data only (tags, levels, calls, Clan Games baselines) in `data/`. In-game API tokens are checked once and never stored.

A clan with a **private war log** can't show `/mywar`, `/calls` or send war reminders. That's a Clash API rule.

**How Clan Games points are counted.** The API has no Clan Games endpoint. The bot reads each linked account's *Games Champion* achievement (lifetime Clan Games points) in the two days before the event and during it; points this event = now minus the value before the start. An account first seen mid-event is counted from then on and marked with `+` (a minimum). Only linked accounts are tracked. The event window is the usual 22nd to 28th, 08:00 UTC (`GAMES_START_DAY` / `GAMES_END_DAY` if Supercell moves it).

## Home clan and channel tools (optional `CLAN_TAG`)

| Command | Who | What it does |
| --- | --- | --- |
| `/help`, `/ping`, `/status` | anyone | Commands by group; online check; health (uptime, Node, last war poll, alerts, Clash API, linked accounts) |
| `/war status\|stats` | anyone | Home clan war status (posted to `WAR_STATUS_CHANNEL_ID` or here) and the last saved snapshot |
| `/war matchup` | anyone | Town Hall spread, hero levels (read at war start), mirrors by Town Hall and a suggested first-hit plan |
| `/war report` | anyone | Result, MVPs, triples, best defenses, missed attacks; for the live war, or the last saved one |
| `/war alerts on\|off` | **bot owner only** | Turns every automatic channel post on or off (alerts, matchup, feed, reports). Saved, survives restarts |
| `/lockdown`, `/unlock` | Manage Channels or bot owner | Stops or allows @everyone sending in this channel |
| `/cleanup count confirm` | **bot owner only** | Deletes the bot's own recent messages. Without `confirm:True` it only previews the count. It is the only command that deletes Discord messages |
| `/panel kind` | **bot owner only** | Posts a standing board (welcome, war room, league, capital) that the bot keeps up to date |
| `/whoami` | Manage Server or bot owner | The bot's roles and permissions here |

All `/war` commands follow the live CWL round during league week.

### What the bot posts by itself (home clan)

None of these ever pings anyone (`allowedMentions` is empty for every message). Each one starts with a one-line headline (event, time, action) above its card.

| Post | When | Where |
| --- | --- | --- |
| Threshold alert (who still has attacks) | `ALERT_MINUTES` before the war or CWL round ends (default 12h, 2h, 30m) | `WAR_ALERTS_CHANNEL_ID` |
| Matchup | once per war: on preparation day, or in the first two hours of battle day | `WAR_REPORT_CHANNEL_ID`, else `WAR_STATS_CHANNEL_ID`, else the alerts channel |
| Live attack feed | each poll with new attacks (one batched card, max 15 lines) | `WAR_FEED_CHANNEL_ID` only; off when unset |
| War report | once when the war or CWL round ends | report channel (as for the matchup) |
| Raid weekend summary | once, Monday after the weekend ends | report channel |
| Owner notice | once per problem the bot cannot fix itself, and once when it is fixed | DM to the bot owner (`OWNER_IDS`, or the application owner) |

`WAR_REPORTS=off` turns the matchup, war report and raid weekend summary off. Every post is remembered in `data/` so a restart never repeats one, and a war first seen in the middle of battle day starts its feed from that moment instead of posting everything at once.

The bot owner is `OWNER_IDS`, or the owner of the Discord application when that is empty. If neither can be read, owner-only commands stay locked.

## Setup

Requires Node 20+. Copy `deploy/env.example` to `.env` and fill it in. Never commit `.env`.

```bash
npm ci
npm test            # 158 tests, no network (about a minute: the whole-story runs)
npm run smoke       # the whole bot against fixtures, no tokens needed
npm run dryrun      # every slash command once against fixtures, replies printed
npm run preflight   # is this machine ready? env, data folder, command payload, Discord + Clash API reachability
npm run live-check -- --tag "#YOURTAG"   # read-only: which bot, which servers, registered commands, real API fields
npm start
npm run health      # exit 0 if the bot wrote a heartbeat recently
```

`npm run preflight` and `npm run live-check` never print a token and never send or change anything. Add `-- --offline` to preflight to skip the network checks. Exit code 0 means ready.

The bot needs no privileged intents and no Administrator permission. It only needs Send Messages, plus Manage Channels or Manage Messages for the channel tools. Members must allow DMs from server members to get reminders.

## Reliability

- **Clash API:** at most 4 requests in flight and about 16 per second; retries with exponential backoff and jitter on 429 (honours `Retry-After`), 5xx, timeouts and network errors; never retries 400/403/404. A 20-second cache and in-flight de-duplication keep a reminder pass cheap.
- **Maintenance (503):** the bot stops calling for 60 seconds at a time, tells users "in maintenance", logs it once, and recovers by itself.
- **Outages:** after two failed war polls in a row (maintenance, refused key/IP, no network) the poll backs off 2, 4, 8... poll intervals, at most 15 minutes, and reminders, boards and Clan Games sampling pause until the API answers again.
- **Owner notices:** a refused key (after 10 minutes), no API answer (after 45 minutes), a private war log (after 30 minutes) or a channel Discord refuses for good (Missing Access/Permissions, Unknown Channel) is DMed to the bot owner once, with the next step, and once when it is fixed. Kept in `settings.json`, so a restart does not repeat it.
- **Discord:** discord.js reconnects by itself; if the connection is still down after 15 minutes the bot exits with code 1 and systemd starts a clean copy.
- **Errors to users:** every failure is a short message that says what to do (bad tag, private war log, key not valid for this IP, rate limit, maintenance, network). No stack traces or raw API text.
- **Storage:** small JSON files in `DATA_DIR`. Each write goes to a temp file, is fsynced, the previous copy is kept as `.bak`, then renamed into place. A file corrupted by a power cut is recovered from `.bak` on start.
- **Restarts:** sent alerts, sent reminders, links, calls, Clan Games baselines and the alerts on/off setting all survive a reboot. Nothing is sent twice.
- **One copy only:** the running bot holds `data/bot.lock`. A second copy on the same data folder refuses to start, so alerts and reminders can never be doubled. A lock left by a crash or power cut is detected and replaced.
- **Shutdown:** SIGTERM/SIGINT stop the timer, wait for the pass in flight, and log out of Discord. Exit code 78 means a configuration problem (missing or refused token); systemd does not restart-loop on it.
- **Secrets:** tokens come from the environment only. Log output is scrubbed of the configured tokens and anything token-shaped before it is written.

## Raspberry Pi (24/7)

**Step-by-step install: [docs/PI.md](docs/PI.md).**

- **systemd (recommended):** `deploy/clash-commander.service`. It's hardened: only `data/` is writable, `MemoryMax=192M`, a 96 MB heap cap, restart on failure, clean stop on reboot.
- **Docker (optional):** `Dockerfile`, with `node:22-alpine`, a non-root user, `HEALTHCHECK` from `src/health.js`, and data in a volume. Run it with `docker run --restart on-failure:5 --env-file .env -v cc-data:/app/data clash-commander`. Not built or tested yet.
- **Health:** no HTTP port is opened. The bot writes `data/heartbeat.json` every poll (time, RSS and heap, Discord connection, Clash API state), and `npm run health` checks it: exit 1 if the poll loop is stale or Discord has been down for more than 10 minutes. A Clash API outage is reported but is not a failure (a restart cannot fix the game).
- **The Clash API key is locked to the public IP**, so the Pi's network needs its own key.

## Code map

| File | Job |
| --- | --- |
| `src/index.js` | Discord gateway, startup, shutdown |
| `src/app.js` | Everything else wired together (used by the bot, the tests and the smoke run) |
| `src/coc.js` | Clash API client: queue, retries, maintenance, cache |
| `src/store.js` | Atomic JSON files with backup recovery |
| `src/commands.js`, `src/companion.js` | Slash commands |
| `src/raids.js`, `src/games.js`, `src/donations.js`, `src/calls.js` | Raid weekend, Clan Games, donations, base calls |
| `src/war.js`, `src/cwl.js`, `src/player.js`, `src/reminders.js`, `src/poller.js` | War, CWL, profile, DM reminders, channel alerts (CWL-aware home war, backoff) |
| `src/intel.js`, `src/tracker.js` | War intelligence (attack classification, matchup, feed, report) and the once-per-war posting |
| `src/preflight.js`, `src/livecheck.js`, `src/validate.js`, `src/health.js` | Preflight, read-only live check, command-payload check, heartbeat |
| `src/lock.js` | One running copy per data folder |
| `src/errors.js`, `src/owner.js`, `src/redact.js` | User messages, owner gate, log scrubbing |
| `scripts/smoke.js`, `scripts/dryrun.js`, `test/fixtures/api/` | Smoke run, dry run of every command, and their API fixtures |

## Clan server upgrade ("#1 Clan")

Onboarding, War Room / League / Capital boards, owner-only admin and the additive server plan: see [docs/SERVER-UPGRADE.md](docs/SERVER-UPGRADE.md). Built and tested on fixtures only; nothing is live. Preview: `npm run preview` writes `docs/review/clan-identity.review.html`.
