# Clash Commander

[![CI](https://github.com/PHTMGatt/War-Oracle-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/PHTMGatt/War-Oracle-Bot/actions/workflows/ci.yml)

**Clash Commander** is a Discord bot for competitive Clash of Clans players. It follows **you**, not one clan. Link your account, and it keeps working whichever clan you're in today. It shows your war and Clan War League attacks, DMs you before a war ends if you still have attacks, and tracks what you've upgraded.

It also keeps War Oracle's home-clan tools (war status, threshold alerts and channel safety commands), and it's the single Clash bot. It absorbed War Oracle and the original Clash Commander; see [MERGE.md](MERGE.md).

It uses the official Clash of Clans API only ([developer.clashofclans.com](https://developer.clashofclans.com)). No scraping, and no data or artwork from other servers.

## Status

Branch `gw/clash-commander-1204`, 2026-12-04: `npm test` passes 31/31, using stubs only. It hasn't been run against Discord or the live Clash API yet, and it isn't deployed.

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
| `/remind mode:on\|off` | DMs you 2h and 30m before a war or CWL round ends if you still have attacks. One DM per war per threshold, and it survives restarts |

Replies are ephemeral (only you see them). The data stored is public tags and levels in `data/links.json`. API tokens are checked once and never stored.

A clan with a **private war log** can't show `/mywar` or send reminders. That's a Clash API rule.

## Home clan and channel tools (optional `CLAN_TAG`)

| Command | Who | What it does |
| --- | --- | --- |
| `/ping`, `/status` | anyone | Online check. Status shows uptime, Node version, the last war poll and alerts |
| `/war status\|stats\|alerts` | anyone | Home clan war status, last snapshot, and alerts on/off |
| `/lockdown`, `/unlock` | Manage Channels | Stops or allows @everyone sending in this channel |
| `/cleanup count` | Manage Messages | Deletes the bot's own recent messages |
| `/whoami` | Manage Server | The bot's roles and permissions here |

## Setup

Requires Node 20+. Copy `deploy/env.example` to `.env` and fill it in. Never commit `.env`.

```bash
npm ci
npm test
npm start
npm run health   # exit 0 if the bot wrote a heartbeat recently
```

The bot needs no privileged intents and no Administrator permission. It only needs Send Messages, plus Manage Channels or Manage Messages for the channel tools. Members must allow DMs from server members to get reminders.

## Raspberry Pi (24/7)

- **systemd (recommended):** `deploy/clash-commander.service`. It's hardened: only `data/` is writable, `MemoryMax=192M`, a 96 MB heap cap, and restart on failure.
- **Docker (optional):** `Dockerfile`, with `node:22-alpine`, a non-root user, `HEALTHCHECK` from `src/health.js`, and data in a volume. Run it with `docker run --env-file .env -v cc-data:/app/data clash-commander`.
- **Health:** no HTTP port is opened. The bot writes `data/heartbeat.json` (time and RSS) every poll, and `node src/health.js` checks it.
- **The Clash API key is locked to the public IP**, so the Pi's network needs its own key.
