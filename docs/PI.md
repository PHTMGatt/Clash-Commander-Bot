# Clash Commander on a Raspberry Pi (24/7)

Exact steps for a Raspberry Pi 3, 4, 5 or Zero 2 W running **64-bit Raspberry Pi OS** (Bookworm or newer).
Every command is run on the Pi. Time: about 15 minutes.

> Status 2026-12-07: these steps are written from the code and the unit file. They have **not been run on a
> real Pi yet**. `npm test` (129), `npm run smoke` (39) and `npm run dryrun` (40) pass on the PC, offline.

## What you need first

| Thing | Where it comes from |
| --- | --- |
| The bot token | Discord Developer Portal > **Clash Commander** app > Bot > Reset Token |
| A Clash API key **for the Pi's public IP** | https://developer.clashofclans.com > My Account > Create New Key |
| The code | This repo. Until the branch is pushed and merged, copy the folder from the PC (step 3b) |

Tokens go in one file on the Pi (`.env`). Never in chat, git, Notion or Mongo.

## 1. Check the Pi

```bash
uname -m
```

It must print `aarch64`. If it prints `armv7l` or `armv6l`, reinstall Raspberry Pi OS **64-bit** first.

## 2. Install Node.js 22

Raspberry Pi OS ships an old Node. Install the current LTS from NodeSource (Node's official Debian packages):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
node -v
```

`node -v` must print `v22.` or higher (the bot needs 20+).

## 3. Create the bot user and get the code

```bash
sudo useradd --system --create-home --home-dir /opt/bots --shell /usr/sbin/nologin bots
```

**3a. From GitHub** (once the branch is merged):

```bash
sudo -u bots git clone https://github.com/PHTMGatt/Clash-Commander-Bot.git /opt/bots/Clash-Commander-Bot
```

**3b. Or copy it from the PC** (works today; run this one on the PC, in PowerShell, with the Pi's name or address):

```powershell
scp -r D:\Code\_wt\clash-commander-1204 pi@raspberrypi.local:/tmp/Clash-Commander-Bot
```

then on the Pi:

```bash
sudo rm -rf /tmp/Clash-Commander-Bot/node_modules /tmp/Clash-Commander-Bot/data /tmp/Clash-Commander-Bot/.git
sudo mv /tmp/Clash-Commander-Bot /opt/bots/Clash-Commander-Bot
sudo chown -R bots:bots /opt/bots/Clash-Commander-Bot
```

## 4. Install and self-test (no tokens needed yet)

```bash
cd /opt/bots/Clash-Commander-Bot
sudo -u bots npm ci --omit=dev
sudo -u bots mkdir -p data
sudo -u bots npm run smoke
```

The last line must be `SMOKE PASS 39/39`. That run uses built-in sample data only; it does not touch Discord or the Clash API.

## 5. Find the Pi's public IP and make the Clash API key

```bash
curl -s https://api.ipify.org; echo
```

On developer.clashofclans.com create a key with that IP in **Allowed IP addresses**. A key made for the PC will not work on the Pi unless both are behind the same router.

## 6. Put the tokens in `.env`

```bash
sudo -u bots cp deploy/env.example .env
sudo chmod 600 .env
sudo -u bots nano .env
```

Fill in `DISCORD_TOKEN` and `COC_TOKEN` (no quotes, no spaces). Everything else is optional:

- `GUILD_ID`: your server's id. Commands appear instantly there instead of after up to an hour.
- `CLAN_TAG` + `WAR_ALERTS_CHANNEL_ID`: only for the home-clan channel alerts.
- `OWNER_IDS`: your Discord user id. Leave empty and the app's owner is used.

Save with Ctrl+O, Enter, Ctrl+X.

## 7. Preflight

```bash
sudo -u bots npm run preflight
```

It checks Node, `.env`, the data folder, the slash-command payload, and that Discord and the Clash API accept the tokens **from this Pi**. It never prints a token. Go on only when the last line says `READY`.

Then the read-only live check with your own player tag (bot identity, servers, and that the real API has every field the bot reads):

```bash
sudo -u bots npm run live-check -- --tag "#YOURTAG"
```

The last line must be `LIVE CHECK PASSED`. Details: [LIVE-CHECK.md](LIVE-CHECK.md).

| Preflight says | Fix |
| --- | --- |
| `DISCORD_TOKEN: not set` / `does not look like a bot token` | Paste the token again in `.env`, no quotes |
| `Discord token: refused (401)` | Reset the token in the Developer Portal, update `.env` |
| `Clash API key: refused: this machine's public IP is not on the key` | Make a new key for the IP from step 5 |
| `Clash API key: cannot be checked: the game is in maintenance` | Wait for the game to come back, run it again |
| `Data folder: not writable` | `sudo chown -R bots:bots /opt/bots/Clash-Commander-Bot/data` |

## 8. Install the service

```bash
sudo cp deploy/clash-commander.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now clash-commander
systemctl status clash-commander --no-pager
```

It should say `active (running)`. Live log:

```bash
journalctl -u clash-commander -f
```

You should see `Clash Commander online as ...` and `Slash commands registered (25)`.

The service starts on boot, restarts itself after a crash, shuts down cleanly on reboot, can only write to its `data/` folder, and is capped at 192 MB of memory.

## 9. Check it in Discord

Follow the 5-minute script in [LIVE-CHECK.md](LIVE-CHECK.md) (part 3). Short version:

1. `/ping` and `/status` (shows uptime, the last Clash API call, linked accounts).
2. `/link tag:#YOURTAG`, then `/mywar`, `/raids`, `/donations`.
3. `/remind mode:on` and make sure your DMs are open for the server.

Health check from the shell (exit code 0 = healthy):

```bash
cd /opt/bots/Clash-Commander-Bot && sudo -u bots npm run health
```

It prints one JSON line, for example `{"ok":true,"reason":"ok","ageSeconds":42,"rssMb":71,"heapMb":38,"api":"ok","gateway":"up"}`:

| Field | Meaning |
| --- | --- |
| `ok` / `reason` | `false` when the poll loop has not finished a pass for 3 polls + 1 minute (stuck or stopped), or Discord has been disconnected for more than 10 minutes. `reason` says which |
| `api` | `down` during game maintenance, a refused key/IP or no network. Reported only: restarting cannot fix it, so it never makes `ok` false |
| `gateway` | `up` or `down`: the Discord connection at the last pass |
| `rssMb`, `heapMb` | memory at the last pass (the unit caps the heap at 96 MB and the process at 192 MB) |

The bot also restarts itself if Discord stays disconnected for 15 minutes straight: it logs `Discord connection down for 15 minutes; restarting.`, exits with code 1, and systemd starts a clean copy 10 seconds later.

## Day to day

| Task | Command |
| --- | --- |
| Restart | `sudo systemctl restart clash-commander` |
| Stop | `sudo systemctl stop clash-commander` |
| Logs (last hour) | `journalctl -u clash-commander --since "1 hour ago"` |
| Update (git install) | `cd /opt/bots/Clash-Commander-Bot && sudo -u bots git pull && sudo -u bots npm ci --omit=dev && sudo -u bots npm run smoke && sudo systemctl restart clash-commander` |
| Back up the data | `sudo tar czf ~/clash-commander-data-$(date +%F).tgz -C /opt/bots/Clash-Commander-Bot data` |

`data/` holds linked accounts, reminders already sent, base calls, Clan Games baselines, the war tracker (which war posts were already made) and settings. Public game data only, no tokens. Each file is written atomically and keeps a `.bak` copy, so a power cut does not lose it.

Logs stay small: the bot logs a lasting problem (maintenance, a refused key) once, not every poll. What only you can fix (a refused key, no internet for 45 minutes, a private war log, a channel the bot may not post in) also reaches you once as a DM from the bot, with the next step; set `OWNER_IDS` so it knows who you are. To cap the journal on a small SD card anyway, set `SystemMaxUse=100M` in `/etc/systemd/journald.conf` and run `sudo systemctl restart systemd-journald`.

## Updating to the 2026-12-07 version

Nothing to migrate: the new state file (`data/war_tracker.json`) is created by itself, and every old setting keeps working.

1. Update the code (the "Update" line in the table above), which also runs the smoke test.
2. Optional, in `.env` (see `deploy/env.example`):
   - `WAR_FEED_CHANNEL_ID`: the channel for the live attack feed. Without it there is no feed.
   - `WAR_REPORT_CHANNEL_ID`: where the matchup, war report and raid weekend summary go. Without it they go to `WAR_STATS_CHANNEL_ID`, else to `WAR_ALERTS_CHANNEL_ID`.
   - `WAR_REPORTS=off`: no matchup, war report or raid weekend summary.
3. `sudo systemctl restart clash-commander`. The bot re-registers its commands on start (`Slash commands registered (25)`), which adds `/help`, `/war matchup` and `/war report`. With `GUILD_ID` set they appear at once; globally, within an hour.
4. `sudo -u bots npm run health` should print `"ok":true` within a few minutes.

If the bot is restarted in the middle of a war, it does not post a matchup for that war and its feed starts from that moment, so the channel is not flooded.

## If something is wrong

| Symptom | Cause and fix |
| --- | --- |
| Service `failed` with exit status 78 | Configuration: missing or refused token, or another copy already runs on the same data folder. Run step 7 and read `journalctl -u clash-commander -n 20`. It does not restart-loop on purpose |
| Worked for days, then every Clash command says the key does not allow this IP | Your ISP changed the Pi's public IP. Repeat steps 5 and 6, then restart |
| Commands do not show up | Global registration takes up to an hour. Set `GUILD_ID` and restart for instant |
| No reminder DMs | The member's DMs are closed for that server, or the clan's war log is private |
| "Clash of Clans is in maintenance" | The game is down. The bot backs off (up to 15 minutes between war polls, reminders paused) and recovers by itself |
| `npm run health` says `Discord connection down` | The Pi lost its network or Discord is down. The bot restarts itself after 15 minutes; check `ping discord.com` and `journalctl -u clash-commander -n 40` |
| No matchup, feed or report posts | `CLAN_TAG` not set, `/war alerts` is off, `WAR_REPORTS=off`, or no channel: the feed needs `WAR_FEED_CHANNEL_ID`; the others need a report, stats or alerts channel. `npm run preflight` shows which are on |
| `/status` shows a red Clash API line | Read the status code there: 403 = key/IP, network = Pi offline |

## Before retiring War Oracle

Run only **one** copy per bot token. Clash Commander and the old War Oracle service share one token now (same app, renamed 2026-12-07), so stop the old War Oracle service before starting Clash Commander, and start it again to go back. Nothing is deleted by these steps.

**On a Pi that already runs War Oracle** (installed by raspbi-pilot), skip steps 3 to 8 and use the switch script from raspbi-pilot (branch `gw/clash-commander-switch-1207`). It copies War Oracle's `.env` and `data/*.json`, runs preflight and the live check, and only then starts `clash-commander` and retires `war-oracle`; if anything fails it puts War Oracle back. Dry run first:

```bash
sudo bash scripts/switch-to-clash-commander.sh                  # shows every step, changes nothing
sudo LIVE_TAG="#YOURTAG" bash scripts/switch-to-clash-commander.sh --apply
sudo bash scripts/switch-to-clash-commander.sh rollback --apply # back to War Oracle
```
