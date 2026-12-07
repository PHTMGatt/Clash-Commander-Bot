# Clash Commander

[![CI](https://github.com/PHTMGatt/Clash-Commander-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/PHTMGatt/Clash-Commander-Bot/actions/workflows/ci.yml)

**Clash Commander** is a Discord bot for competitive Clash of Clans players. It follows **you**, not one clan. Link your account, and it keeps working whichever clan you're in today. It shows your war and Clan War League attacks, DMs you before a war ends if you still have attacks, and tracks what you've upgraded.

It also keeps War Oracle's home-clan tools (war status, threshold alerts and channel safety commands), and it's the single Clash bot. It absorbed War Oracle and the original Clash Commander; see [MERGE.md](MERGE.md).

It uses the official Clash of Clans API only ([developer.clashofclans.com](https://developer.clashofclans.com)). No scraping, and no data or artwork from other servers.

## Status

Branch `gw/clash-commander-1204`, 2026-12-05 (local, not pushed):

- `npm test`: 92/92 pass (stubs and fixtures, no network).
- `npm run smoke`: 39/39. The whole bot minus Discord's gateway against API fixtures: the alert and reminder loop, a restart, owner gates, maintenance and bad-key handling.
- `npm run dryrun`: 34/34. Every one of the 26 command paths is run once and its reply printed.
- `npm run preflight` and `npm run live-check` are ready for when the tokens are in `.env`; both are tested against stubs only.
- **Not done yet:** no run against real Discord or the live Clash API (no token has been set), nothing run on a Pi, Docker image not built. The API fixtures are hand-built to the documented format; `npm run live-check -- --tag "#TAG"` is what confirms them against the real API.

**Going live: [docs/LIVE-CHECK.md](docs/LIVE-CHECK.md)** (what it needs, the read-only check, and a 5-minute Discord script).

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

Replies are ephemeral (only you see them), except `/calls`, which is a board for the clan. The data stored is public game data only (tags, levels, calls, Clan Games baselines) in `data/`. In-game API tokens are checked once and never stored.

A clan with a **private war log** can't show `/mywar`, `/calls` or send war reminders. That's a Clash API rule.

**How Clan Games points are counted.** The API has no Clan Games endpoint. The bot reads each linked account's *Games Champion* achievement (lifetime Clan Games points) in the two days before the event and during it; points this event = now minus the value before the start. An account first seen mid-event is counted from then on and marked with `+` (a minimum). Only linked accounts are tracked. The event window is the usual 22nd to 28th, 08:00 UTC (`GAMES_START_DAY` / `GAMES_END_DAY` if Supercell moves it).

## Home clan and channel tools (optional `CLAN_TAG`)

| Command | Who | What it does |
| --- | --- | --- |
| `/ping`, `/status` | anyone | Online check. Status shows uptime, Node version, the last war poll, alerts, Clash API health and linked accounts |
| `/war status\|stats` | anyone | Home clan war status and last snapshot |
| `/war alerts on\|off` | Manage Server or bot owner | Turns channel alerts on or off. Saved, survives restarts |
| `/lockdown`, `/unlock` | Manage Channels or bot owner | Stops or allows @everyone sending in this channel |
| `/cleanup count confirm` | **bot owner only** | Deletes the bot's own recent messages. Without `confirm:True` it only previews the count. It is the only command that deletes Discord messages |
| `/whoami` | Manage Server or bot owner | The bot's roles and permissions here |

The bot owner is `OWNER_IDS`, or the owner of the Discord application when that is empty. If neither can be read, owner-only commands stay locked.

## Setup

Requires Node 20+. Copy `deploy/env.example` to `.env` and fill it in. Never commit `.env`.

```bash
npm ci
npm test            # 92 tests, no network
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
- **Health:** no HTTP port is opened. The bot writes `data/heartbeat.json` (time and RSS) every poll, and `node src/health.js` checks it.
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
| `src/war.js`, `src/cwl.js`, `src/player.js`, `src/reminders.js`, `src/poller.js` | War, CWL, profile, DM reminders, channel alerts |
| `src/preflight.js`, `src/livecheck.js`, `src/validate.js`, `src/health.js` | Preflight, read-only live check, command-payload check, heartbeat |
| `src/lock.js` | One running copy per data folder |
| `src/errors.js`, `src/owner.js`, `src/redact.js` | User messages, owner gate, log scrubbing |
| `scripts/smoke.js`, `scripts/dryrun.js`, `test/fixtures/api/` | Smoke run, dry run of every command, and their API fixtures |

## Clan server upgrade ("#1 Clan")

Onboarding, War Room / League / Capital boards, owner-only admin and the additive server plan: see [docs/SERVER-UPGRADE.md](docs/SERVER-UPGRADE.md). Built and tested on fixtures only; nothing is live. Preview: `npm run preview` writes `docs/review/clan-identity.review.html`.
