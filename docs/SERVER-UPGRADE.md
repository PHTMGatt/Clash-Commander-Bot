# "#1 Clan" server upgrade

State: **built and tested locally on fixtures. Nothing is live.** No Discord change was made, the bot was not deployed, and the real server has **not been audited yet** (the audit below ran on a stand-in state file).

## 1. Audit (read-only)

`server/cli.mjs audit` lists channels, roles, permission overwrites, bots and what holds power, and saves it. It only sends GET requests (through discord-builder's REST client, which also refuses DELETE).

What exists today:

- `audit/fixture/AUDIT.md`: audit of `server/fixtures/clan.state.json`, a **stand-in** written by hand. It proves the tool; it says nothing true about the real server.
- The real audit still has to be run by Gandalf, because the builder token is only unlocked inside `discord-builder/run.ps1` and that script launches only its own CLI.

Two ways to get the real audit (both read-only):

1. Inventory with what already exists (roles and channels, no overwrites), from `D:\Code\_tools\discord-builder`:
   ```powershell
   .\run.ps1 plan --server workshop --picks picks\workshop.picks.json --live --guild 1179146733763186688 --json
   ```
   Everything the server has shows up under `wouldRemove` (nothing is removed; it is a plan).
2. Full audit with overwrites: the discord-builder owner adds a one-line wrapper that, after the token is in `DISCORD_BUILDER_TOKEN`, runs
   ```powershell
   node D:\Code\_wt\clash-commander-1204\server\cli.mjs audit --live --out D:\Code\_wt\clash-commander-1204\audit\live
   ```
   It writes `AUDIT.md`, `clan.audit.json` and `clan.state.json` (no tokens in any of them). Without the token it stops with exit code 2.

Then re-run the plan and guest view on the real state:

```powershell
node server/cli.mjs plan --state audit/live/clan.state.json
```
```powershell
node server/cli.mjs access --state audit/live/clan.state.json
```

## 2. What the plan adds (and what it never touches)

On the stand-in state: 25 steps, **all creates**. `plan` exits 1 if any step would change something that exists.

- Roles (all with zero permissions): Clan Member, Visitor, Linked, TH10 to TH17, Test Guest.
- Command Center: `start-here` (read-only welcome board), `commander` (bot commands).
- War Room: `war-status`, `war-calls`, voice `War Table`.
- Clan War League: `cwl-standings`, `cwl-talk`. Clan Capital: `raid-weekend`, `capital-talk`.
- Clan rooms are hidden from @everyone and open with Clan Member. Guests see only `start-here` and `commander` among the new rooms.

Never: rename the server, edit or delete an existing channel, role, overwrite or message, remove a bot, touch a member. Existing leadership roles and their permissions are not referenced anywhere in the blueprint.

## 3. What the bot does

| Area | Commands / surface | Data |
|---|---|---|
| Onboarding | Welcome card with **Link my account** and **Refresh my roles** | Tag and call name: manual. Name, Town Hall, clan: auto (Clash API) |
| War Room | `/warroom`, `/war status`, `/war stats`, `/mywar`, `/call` `/calls` `/uncall`, war-room board | auto; base calls manual |
| CWL | `/league` (standings, today's matchups, clan attackers), `/cwl` (your rounds), league board, reminders | auto |
| Clan Capital | `/raids` (totals, who has attacks left, participation), capital board | auto |
| Profiles | `/player`, `/me`, `/progress`, `/donations`, `/games` | auto |
| Boards | `/panel kind:welcome|warroom|league|capital` posts a card once, the bot then edits it in place | auto |

Every card footer reads `Clash Commander · <section> · Data: auto (Clash API)` (or `manual input` where a member typed it). Plain-text answers end with the same mark.

Onboarding flow: button, then a form (player tag, optional call name, optional in-game API token). The tag is checked against the official API. Roles given: Linked, the Town Hall role, and **Visitor**. **Clan Member** needs both: the account is in the home clan (`CLAN_TAG`) and the member proved it with the in-game API token. The token is sent once to the official verify endpoint and is never stored or logged.

## 4. Security

- **Leadership is untouched.** The bot can only add or remove roles on its allowlist (Clan Member, Visitor, Linked, TH10 to TH17). In-game rank (leader, co-leader, elder) maps to no Discord role. A role with an allowlisted name is still refused if it is managed, carries any moderation or management permission, or sits at or above the bot's role.
- **Bot admin is one user id.** `/panel`, `/war alerts` and `/cleanup` check the caller's id on the bot side against `OWNER_IDS` (set to `545066022655229955`). Discord permissions, including Administrator, do not open them. `/panel` is also hidden by default in Discord.
- **Untrusted input.** Unknown button or form ids are ignored; a form id sent as a button (or the reverse) is dropped; extra form fields are never read; other servers and DMs are refused; one tag belongs to one member; 5 role changes per member per 10 minutes.
- **Minimal bot permissions:** View Channels, Send Messages, Embed Links, Read Message History, plus **Manage Roles** for onboarding, with the bot's role just above the allowlisted roles and below all leadership roles. `/lockdown` and `/cleanup` need Manage Channels / Manage Messages only if those commands are wanted. Never Administrator.

## 5. Tests

- `npm test`: 90/90. `test/server.test.js` covers the allowlist, onboarding (guest view, wrong token, stolen tag), forged interactions, owner-only admin as seen by a server admin, boards, cards, the source mark, and the plan (additive only, guest view PASS).
- `npm run smoke` 39/39, `npm run dryrun` 34/34 (26 command paths).
- Found by the tests: a form label longer than Discord allows, which would have broken onboarding live. Fixed.

## 6. Look

`npm run preview` writes original SVG art to `assets/brand/` (banner, icon, welcome strip in Forge gold and War crimson) and the review page `docs/review/clan-identity.review.html` with five switchable elements and Like / Change marks. Brief and reference: `assets/brand/brief.md`. Draft, not approved by Bryen. Not checked: real Discord rendering, PNG export, the live clan's data.

## 7. Going live later (each step needs Bryen's OK)

1. Real audit (section 1), then `plan` and `access` on the real state.
2. Bryen reviews the plan and the preview page.
3. Gandalf applies the plan with discord-builder.
4. `.env`: `OWNER_IDS=545066022655229955`, `GUILD_ID=1179146733763186688`, `CLAN_TAG`, tokens typed by Bryen. Give the bot Manage Roles and place its role.
5. `npm run preflight`, start the bot, `/panel kind:welcome` in `start-here`, the other three boards in their rooms.
