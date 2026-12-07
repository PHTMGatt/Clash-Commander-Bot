# "#1 Clan" server upgrade

State: **built and tested locally. Nothing is live.** No Discord change was made and the bot was not deployed. The real server was audited read-only (GET requests only) by Gandalf on 2026-12-05; the result is in `audit/live/`.

## 1. Audit (read-only)

`server/cli.mjs audit` lists channels, roles, permission overwrites, bots and what holds power, and saves it. It only sends GET requests (through discord-builder's REST client, which also refuses DELETE).

Saved: `audit/live/AUDIT.md`, `clan.audit.json`, `clan.state.json` (real server, no tokens). `audit/fixture/` is an earlier hand-written stand-in used only to test the tool.

Real server in short: 6 categories, 14 channels, 7 roles (Admin, Discord Mods, Verified Members, Server Booster and three bot roles), bots YAGPDB.xyz, Sapphire and War Oracle.

Re-run on the saved state (no network):

```powershell
node server/cli.mjs plan --state audit/live/clan.state.json
```
```powershell
node server/cli.mjs access --state audit/live/clan.state.json
```

Add `--bot 1465421621874397298` to plan for the War Oracle bot account instead of the Clash Commander app (see findings).

## Owner findings from the real audit (Bryen decides; nothing was changed, nothing is ever deleted)

1. **`#🛠・mod-hub` is open to everyone.** The Admin category and the channel have no permission overwrites, and @everyone can view and send server-wide. Any member can read and write the mod channel today. Fix (owner or leadership, in Discord): deny View Channel for @everyone on the Admin category and allow it for Admin and Discord Mods. Not part of this plan, because the plan never edits existing channels.
2. **Sapphire holds Administrator.** A third-party bot with full control of the server. Its role sits low (position 3), which limits nothing: Administrator ignores position for channels. If it is only used for a few features, give it only those permissions. YAGPDB.xyz also holds Manage Server, Manage Roles, Kick and Ban.
3. **Verified Members can ping @everyone** in General Chat, trading, announcements (allowed by the category overwrite). Probably unintended.
4. **Existing rooms the new layout overlaps** (owner call which to keep; the bot works with either):
   - `⚔️ War Control` (`war-status`, `war-alerts`, `war-stats`, `bot-commands`) overlaps the new War Room. The plan now **reuses the existing war-status** and creates no second one. War Control is visible to everyone, read-only; the new War Room is clan-only.
   - `🤖-bot-commands` overlaps the new `commander`.
   - `👋・welcome` overlaps the new `start-here`. The welcome card could go in `welcome` instead, but the bot would need a send permission added there (an edit to an existing channel, so not in this plan).
   - The `Verified Members` role overlaps `Linked` / `Clan Member`. It gates General Chat and voice today. Onboarding does **not** give it (not on the allowlist); adding it is an owner decision.
5. **Which bot account runs Clash Commander. DECIDED 2026-12-07:** the account in the server (1465421621874397298) was renamed Clash Commander with the new icon; the old app 1373178255120666674 is "Clash Commander (retired)". Original finding: The Clash Commander app (1373178255120666674) is not in the server; War Oracle (1465421621874397298) is, with View, Send, Read History and overwrites in War Control. Either invite the Clash Commander app, or run the merged bot under the War Oracle account (no invite, existing channel access keeps working). Plan for the second with `--bot 1465421621874397298`.
6. **The builder bot cannot apply yet.** It has no role of its own in the server, so it holds only what @everyone holds. The plan's "bot's own role was not found" warning is about that account. This blueprint uses no `@self` overwrites, so nothing is silently skipped, but creating roles and channels needs Manage Roles and Manage Channels granted by Bryen for the apply, and they can be removed again after.
7. **Role order for onboarding.** New roles are created at the bottom. The bot that runs onboarding needs Manage Roles and its role above them; War Oracle's role is at position 2, below Admin (8) and Discord Mods (7), which is where it should stay.

## 2. What the plan adds (and what it never touches)

On the real state: 24 steps, **all creates** (25 on the stand-in, which has no war status channel). `plan` exits 1 if any step would change something that exists.

- Roles (all with zero permissions): Clan Member, Visitor, Linked, TH10 to TH17, Test Guest.
- Command Center: `start-here` (read-only welcome board), `commander` (bot commands).
- War Room: `war-calls`, voice `War Table` (and `war-status` only where the server has none; the real one has).
- Clan War League: `cwl-standings`, `cwl-talk`. Clan Capital: `raid-weekend`, `capital-talk`.
- Clan rooms are hidden from @everyone and open with Clan Member. Guests see only `start-here` and `commander` among the new rooms.

Never: rename the server, edit or delete an existing channel, role, overwrite or message, remove a bot, touch a member. Existing leadership roles (Admin, Discord Mods) and their permissions are not referenced anywhere in the blueprint; a test checks that no step carries the id of an existing role or channel.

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

- `npm test`: 92/92, including the plan and guest view on the real audited state. `test/server.test.js` covers the allowlist, onboarding (guest view, wrong token, stolen tag), forged interactions, owner-only admin as seen by a server admin, boards, cards, the source mark, and the plan (additive only, guest view PASS).
- `npm run smoke` 39/39, `npm run dryrun` 34/34 (26 command paths).
- Found by the tests: a form label longer than Discord allows, which would have broken onboarding live. Fixed.

## 6. Look

`npm run preview` writes original SVG art to `assets/brand/` (banner, icon, welcome strip in Forge gold and War crimson) and the review page `docs/review/clan-identity.review.html` with five switchable elements and Like / Change marks. Brief and reference: `assets/brand/brief.md`. Draft, not approved by Bryen. Not checked: real Discord rendering, PNG export, the live clan's data.

## 7. Going live later (each step needs Bryen's OK)

1. Bryen decides the owner findings (mod-hub, Sapphire, which bot account, overlaps).
2. Bryen reviews the plan and the preview page.
3. Gandalf applies the plan with discord-builder.
4. `.env`: `OWNER_IDS=545066022655229955`, `GUILD_ID=1179146733763186688`, `CLAN_TAG`, tokens typed by Bryen. Give the bot Manage Roles and place its role.
5. `npm run preflight`, start the bot, `/panel kind:welcome` in `start-here`, the other three boards in their rooms.
