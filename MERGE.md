# Clash Commander merge plan (2026-12-04)

Bryen's direction is two bots only: **Gandalf the White** and **Clash Commander**. Clash Commander keeps its Discord identity and becomes a competitive player companion that works in any clan.

## Final repo and code base

- **Code base: War-Oracle-Bot.** It already held everything Clash Commander did, plus tests, CI, security workflows, restart-safe alerts and the Pi installer. The old Clash-Commander-Bot repo is gone from GitHub (404). The only copy is the local folder `D:/Code/Clash-Commander-Bot` (6 basic commands, all already ported). Keep it as history and don't build on it.
- **Branch:** `gw/clash-commander-1204` in `D:/Code/_wt/clash-commander-1204`. It's War Oracle's `claude-forge` plus `/status` (29a55e4, folded in; the separate War Oracle push is cancelled) plus the player companion and Pi files. Local only.
- **Repo name (Bryen's step, later):** rename GitHub `War-Oracle-Bot` to `Clash-Commander-Bot`. The name is free now that the old repo is gone, and GitHub redirects the old URLs. Then update the CI badge and raspbi-pilot's `War-Oracle-Bot` paths and unit name.

## How the Clash Commander identity runs it

The Discord identity is the **application**, not the code. The same code runs as Clash Commander once it logs in with Clash Commander's token:
1. In the Developer Portal for the **Clash Commander** app (client 1373178255120666674), reset the bot token. This is Bryen's step. Then put it in `.env` as `DISCORD_TOKEN` on the host. Tokens never go to chat, git, Mongo or Notion.
2. Invite Clash Commander to the servers with scopes `bot applications.commands` and View Channel and Send Messages, plus Manage Channels and Manage Messages only where the channel tools are wanted. No Administrator.
3. Start the bot. It registers its slash commands on startup (set `GUILD_ID` for instant registration in one server).
4. Stop the War Oracle service, so there aren't two copies, and retire the War Oracle app later (Bryen's call; nothing is deleted).
5. Make a new COC_TOKEN key for the Pi's public IP.

## What's carried over, what's new

- **From War Oracle:** `/war status|stats|alerts`, threshold alerts (deduplicated across restarts), snapshot, `/ping`.
- **From the original Clash Commander:** `/lockdown`, `/unlock`, `/cleanup`, `/whoami`, `/status`. Clash Commander had no permission checks on these; they're gated now.
- **New (player companion, official API endpoints):** `/link` (`GET /players/{tag}`, with optional `POST /players/{tag}/verifytoken`), `/unlink`, `/me`, `/player`, `/mywar` (`/clans/{tag}/currentwar`, falling back to the CWL round), `/cwl` (`/clans/{tag}/currentwar/leaguegroup` and `/clanwarleagues/wars/{warTag}`), `/progress` (level snapshots), `/remind` (DM attack reminders that work for any linked account's clan).
- **Pi:** `deploy/clash-commander.service`, `Dockerfile`, `deploy/env.example` (no secrets), `src/health.js` heartbeat check, memory caps.

## Hardening and features pass (2026-12-04, second session)

Goal: ready for its first live run the moment the token is in `.env`. All local on `gw/clash-commander-1204`.

- **Hardening:** rate-limited Clash API client with backoff, maintenance handling and a short cache (`src/coc.js`); atomic JSON storage with `.bak` recovery (`src/store.js`); graceful shutdown and exit code 78 for config problems (`src/index.js`); one error-to-message map (`src/errors.js`); log scrubbing (`src/redact.js`); bot-owner gate (`src/owner.js`).
- **Owner and permission gates:** `/cleanup` is bot-owner only and needs `confirm:True` (preview otherwise); it is the only command that deletes Discord messages. `/war alerts` needs Manage Server or the owner and is now saved across restarts.
- **New features (own implementations, official API only):** `/raids` + raid-weekend DM reminders (`/clans/{tag}/capitalraidseasons`), `/games` (Games Champion achievement delta from `/players/{tag}`), `/donations` (`/clans/{tag}` member list), `/call` `/uncall` `/calls` base-call board (war data from `/currentwar` or the CWL round).
- **Tooling:** `npm run smoke` (39 steps against fixtures), `npm run preflight` (env, data folder, command payload, reachability; never prints secrets), `docs/PI.md`.
- **Tests:** 63/63 (`npm test`), smoke 39/39. No network in either.

## One bot, ready for live verification (2026-12-05)

- **Consolidation is complete in code.** One entry point, one command set (24 commands, 26 command paths), one data folder. War Oracle's setting names and data files (`alerts_sent.json`, `war_snapshot.json`) are unchanged, so a War Oracle install is taken over in place: a test proves an alert War Oracle already posted is not posted again. The original Clash Commander's `.env` (`DISCORD_TOKEN`, `GUILD_ID`) also works as it is.
- **One copy only:** `src/lock.js` holds `data/bot.lock`; a second copy on the same data folder refuses to start. War Oracle on a *different* token and folder would still double the channel alerts, so it must be stopped before Clash Commander starts (Bryen's step, reversible).
- **Dry run:** `npm run dryrun` runs every registered command once against fixtures and prints the replies. It fails if a registered command is not exercised.
- **Live check:** `npm run live-check -- --tag "#TAG"` is read-only (GET requests only): bot identity, servers, registered commands, and whether the real API responses contain every field the bot reads. This is what replaces trust in the hand-built fixtures.
- **Guide:** `docs/LIVE-CHECK.md` (what it needs, steps, 5-minute Discord script, going back).
- **Tests:** 92/92, smoke 39/39, dry run 34/34. Still no live run: no token has been set.
- **What is left of the old names:** the GitHub repo name and CI badge (`War-Oracle-Bot`, until the rename), `.gitleaks.toml`'s title, and the `WarOracle.png` image file (unused by the code; left in place).

## Finishing pass (2026-12-07)

- **Feature audit:** every command path (26) is registered, handled, calls the official API through `src/coc.js` and answers with a card or a sourced line; the dry run exercises all of them against fixtures. Each feature has its own fixture tests (linking, war alerts, CWL, raids, donations, base calls, reminders, Clan Games, boards, /status, channel tools).
- **Bugs fixed:** CWL rounds come without `attacksPerMember`, so `/warroom` and the War Room board listed nobody as still to attack (now one attack each); a stray `%` in a tag gave an internal error instead of "not a valid tag".
- **Cards:** one palette, `Clash Commander · <section> · Data: ...` footer and a timestamp on every card (including `/whoami`, which was unbranded).
- **No pings:** the Discord client defaults to `allowedMentions: { parse: [] }` for every message, reply and edit; channel posts also set it themselves.
- **24/7:** `src/runtime.js` (client options, poll loop that cannot start twice on a gateway re-identify, bounded graceful shutdown); gateway reconnect/resume logged; reminder DMs refused for good (closed DMs) are not retried every poll; a lasting API refusal (403 key/IP) is logged once, not every 3 minutes.
- **Tests:** 104/104, smoke 39/39, dry run 34/34.
- **Pi switch:** raspbi-pilot branch `gw/clash-commander-switch-1207`: unit renamed `clash-commander`, and `scripts/switch-to-clash-commander.sh` (dry run by default, copies War Oracle's `.env` and `data/*.json`, preflight + live check before the switch, automatic fallback to War Oracle, `rollback` mode).

## Overnight upgrade (2026-12-07, branch `gw/clash-op-1207`)

**War Oracle parity, checked feature by feature** against War Oracle's last own code (`18c9296:index.js` and its README):

| War Oracle feature | Where now | Tested by |
| --- | --- | --- |
| `/ping` | `src/commands.js` | reliability, dry run |
| `/war status` (posts to `WAR_STATUS_CHANNEL_ID`) | `src/commands.js`, now CWL-aware | reliability, dry run |
| `/war stats` from the saved snapshot (`WAR_STATS_CHANNEL_ID`) | `src/commands.js`, `src/poller.js` | reliability (snapshot keeps the last war), dry run |
| `/war alerts on\|off` | owner only, saved across restarts | hardening |
| Threshold alerts (`ALERT_MINUTES`, once per war) | `src/war.js`, `src/poller.js`, `data/alerts_sent.json` | war, reliability, live (War Oracle data taken over with no repeat) |
| Polling every `POLL_SECONDS` | `src/runtime.js`, `src/app.js` | hardening, polish |
| Commands locked to `BOT_COMMANDS_CHANNEL_ID` | `src/commands.js` | commands (new parity test) |
| Same `.env` names and data files | `src/config.js` | live |
| README promise "snapshot tracking to detect meaningful changes" (never built in War Oracle) | now the live attack feed (`src/intel.js`, `src/tracker.js`) | intel |

**Gap found and closed:** War Oracle (and the merged bot until now) only read `/currentwar`, which says "not in war" for the whole CWL week, so the home clan got no alerts during league week. The home war now falls back to the live league round.

**Built:** war intelligence (matchup, live feed, end-of-war report, `/war matchup`, `/war report`), raid weekend summary post, `/help`, tag autocomplete, one-member-per-account linking with verified moves, Discord-timestamp reminders, poll backoff and outage gating, gateway watchdog, richer heartbeat, bounded API cache. Details in the README ("What's new").

**Checked, no change needed:** donations board (ratios, rank, zero donors), CWL `/cwl` and `/league` (per-member stars across the week, missed attacks), reminders across restarts (sent keys on disk) and time zones (everything computed in UTC from the API's end times), atomic storage, graceful shutdown.

**Original Clash Commander ideas (old README, never implemented):** `/audit` exists as the offline server audit CLI (`server/`); `/whois`, `/note`, `/notes`, `/inactive`, `/ping mods|leaders` were not built: mod/leader pings go against the no-pings decision, leadership notes would store opinions about members (Bryen's call), and the API has no "last seen" for an honest inactivity report.

**Tests:** 104 -> 128 (`npm test`), smoke 39/39, dry run 34 -> 40. Offline only; nothing ran against Discord, the Clash API or a Pi.

## Open

- **Black Death Discord study:** needs Bryen's logged-in Discord. Skipped; to do when he can.
- **Ideas not built:** a per-TH max-level table so `/progress` can show "what's left" (the API's `maxLevel` is the game max, not the TH cap), a scheduled upgrade digest, and a channel post for Clan Games results (raid weekend results are posted since 12-07).
- **Not verified live:** Discord, the Clash API, the Pi, Docker build and RSS on a Pi. The API fixtures are hand-built to the documented format; the first live run should confirm the field names used for raid seasons (`attackLimit`, `bonusAttackLimit`, `capitalResourcesLooted`) and the `Games Champion` achievement.
- **Known limits:** `/link` without an API token is unverified, so anyone can link any public tag (read-only data; calls and reminders then act for that tag). Clan Games dates are assumed (22nd to 28th) because the API does not publish them. A member who raided in another clan earlier the same weekend can be shown with more attacks left than they have.
- **Identity (2026-12-07, done):** the War Oracle app 1465421621874397298 is now named Clash Commander with the new icon, so there's **no token swap**. The old app 1373178255120666674 is "Clash Commander (retired)".
- **Bryen's steps:** repo rename, push and merge, Pi install (`docs/PI.md`), and retiring Captain Hook and the old apps.
