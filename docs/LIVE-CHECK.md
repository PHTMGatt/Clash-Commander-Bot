# Clash Commander: live verification

How to take the bot from "passes on fixtures" to "checked live". Three parts:

1. **Before any token** (2 minutes, already green on the PC): tests, smoke, dry run.
2. **Tokens in, read-only check** (3 minutes): `npm run preflight`, then `npm run live-check`. Sends nothing.
3. **The 5-minute Discord script**: start the bot and run 10 commands in a server.

> Status 2026-12-05: parts 2 and 3 have **not been run**. No token has ever been set on this branch.
> Everything below is prepared and tested against stubs only.

Rule for all of it: tokens go only into the `.env` file next to `package.json`. Never into chat, git, Notion, Mongo or a screenshot. No script here prints one.

---

## Part 1. No tokens needed

Run in the project folder (`D:\Code\_wt\clash-commander-1204` on the PC, or `/opt/bots/Clash-Commander-Bot` on the Pi).

```powershell
npm ci
```

```powershell
npm test
```

```powershell
npm run smoke
```

```powershell
npm run dryrun
```

| Command | Must end with |
| --- | --- |
| `npm test` | `pass 71`, `fail 0` |
| `npm run smoke` | `SMOKE PASS 39/39` |
| `npm run dryrun` | `DRY RUN PASS 34/34` |

`npm run dryrun` runs **every** slash command once against sample data and prints exactly what a member would see, so you can read the bot's answers before it is ever online. It fails if a registered command is missing from the run.

---

## Part 2. Tokens in, read-only check

### What it needs

| Setting | Needed? | Where it comes from |
| --- | --- | --- |
| `DISCORD_TOKEN` | **Yes** | The token War Oracle already uses. Since 2026-12-07 that app (1465421621874397298) **is** Clash Commander (renamed, new icon), so no new token and no Reset Token |
| `COC_TOKEN` | **Yes** for every Clash feature | https://developer.clashofclans.com > My Account > Create New Key, with **this machine's public IP** as the allowed IP |
| `GUILD_ID` | Recommended for the test | Your test server's id (Discord > right-click the server > Copy Server ID). Commands then appear instantly instead of after up to an hour |
| `OWNER_IDS` | Optional | Your Discord user id. Empty = the owner of the Discord app is used |
| `CLAN_TAG`, `WAR_ALERTS_CHANNEL_ID` | Optional | Only for home-clan channel alerts. The same values War Oracle used work unchanged |

A War Oracle `.env` works as it is: the setting names did not change, and its `DISCORD_TOKEN` already belongs to the Clash Commander app.

### Steps

1. **Stop War Oracle** wherever it runs, so two bots do not post the same alerts. This is reversible: start it again to go back. Nothing is deleted.
2. Create `.env` from the template and fill in the two tokens (no quotes, no spaces):

```powershell
Copy-Item deploy\env.example .env
```

```powershell
notepad .env
```

3. **Invite the bot** to your test server if it is not there yet: Developer Portal > Clash Commander > OAuth2 > URL Generator > scopes `bot` and `applications.commands` > permissions View Channels and Send Messages (add Manage Channels and Manage Messages only if you want `/lockdown` and `/cleanup`). Open the generated link and pick the server. No Administrator.
4. Preflight:

```powershell
npm run preflight
```

Go on only when the last line is `READY`. Each `✖` line says what to fix.

5. Live check, with your own player tag:

```powershell
npm run live-check -- --tag "#YOURTAG"
```

It only reads. It tells you:

| Line | Good | If not |
| --- | --- | --- |
| Bot identity | `"Clash Commander"` | `belongs to "War Oracle"`: wrong token in `.env` |
| Servers | your server is listed | invite the bot (step 3) |
| Slash commands | `none registered yet` before the first start is normal; `all 24 registered` after | restart the bot |
| Player / Clan / War / Raid lines | `has ...` | a `✖ ... has no <field>` line means the real API differs from the sample data: stop and send that line to the developer |
| Clan Games source | `"Games Champion" achievement present` | `/games` cannot count; report it |
| War | `has ...`, or `not in a regular war`, or a warning about a private war log | private war log: `/mywar` and `/calls` cannot work for that clan (Clash API rule) |

The last line must be `LIVE CHECK PASSED`.

---

## Part 3. The 5-minute Discord script

Start the bot and leave the window open:

```powershell
npm start
```

It must print `Clash Commander online as ...` and `Slash commands registered (24)`. Then in your test server:

| Minute | Type | You should see | Fail if |
| --- | --- | --- | --- |
| 0:00 | `/ping` | `Online. Uptime 0h 0m.` | "The application did not respond" |
| 0:20 | `/status` | Green embed; **Clash API** line says `OK` or `No calls yet`; no token anywhere | red Clash API line |
| 0:40 | `/link tag:#YOURTAG` | `Linked **YourName** (#TAG)` with your real in-game name | "Not found" (tag typo) or a key/IP message |
| 1:00 | `/me` | Your TH level, trophies and current clan, all correct | wrong account data |
| 1:20 | `/mywar` | Your attacks left and the time left **match the game**, or "not in a war right now" if that is true | numbers differ from the game |
| 1:50 | `/raids` | Capital gold, your attacks and "Still have attacks" match the in-game raid screen (Friday to Monday) | attacks used or left are wrong |
| 2:20 | `/donations` | Top donors match the clan's member list sorted by donations | order or numbers wrong |
| 2:50 | `/calls` | During a war: a **public** board listing every enemy base. Then `/call base:1`, `/calls` again shows your name on #1, then `/uncall base:1` | board missing bases, or the call is not shown |
| 3:30 | `/games` | Explains when Clan Games start, or shows your points during the event (22nd to 28th) | an error message |
| 3:50 | `/progress` | `No finished upgrades since <today>` (the baseline was saved when you linked) | an error message |
| 4:10 | `/remind mode:on` | `I will DM you ...` | an error message |
| 4:30 | `/cleanup` (no options) | `Preview: this would delete N of my messages` and **nothing is deleted** | anything gets deleted |
| 4:50 | In the terminal press `Ctrl+C` | `SIGINT: shutting down`, and the window returns within about 10 seconds | it hangs |

Then start it again (`npm start`) and run `/me`: your account must still be linked. That proves the data survives a restart.

Two things cannot be seen in five minutes. Leave the bot running and check them when they happen:

- **Reminder DM**: with `/remind mode:on` and an attack left, a DM arrives 2 hours and 30 minutes before the war ends (8 hours and 90 minutes before raid weekend ends). One DM per threshold, never a repeat.
- **Channel alert** (only with `CLAN_TAG` and `WAR_ALERTS_CHANNEL_ID`): one alert in the alerts channel at each threshold in `ALERT_MINUTES`.

### Record the result

Write down for each row: ✔ or ✖, and for a ✖ what you saw. A screenshot is fine as long as the terminal with `.env` open is not in it.

### If something goes wrong

| What you see | What to do |
| --- | --- |
| The bot window closes at once with "DISCORD_TOKEN is not set" or "Discord refused the bot token" | Fix `.env`, run `npm run preflight` |
| "Another Clash Commander is already running on this data folder" | A copy is already running. Close the other window or stop the service; one copy only |
| Commands do not appear | Set `GUILD_ID` in `.env` and restart, or wait up to an hour for global registration |
| Every Clash command says the key does not allow this IP | New key for this machine's public IP |
| "Clash of Clans is in maintenance" | The game is down. The bot recovers by itself; test later |
| Anything else odd | Press `Ctrl+C`. Nothing needs undoing: the bot only wrote small files into `data/` |

### Going back

Stop Clash Commander (`Ctrl+C`, or `sudo systemctl stop clash-commander` on the Pi) and start War Oracle again. Both use the same file names in `data/`, and neither deletes the other's data.

---

## After a clean live check

These are Bryen's decisions, one at a time, none of them done by the scripts above:

1. Push the branch and open a pull request.
2. Install on the Pi: [PI.md](PI.md).
3. ~~Rename the GitHub repo `War-Oracle-Bot` to `Clash-Commander-Bot`.~~ Done: the repo is `PHTMGatt/Clash-Commander-Bot`.
4. Retire the War Oracle app and the old bots.
