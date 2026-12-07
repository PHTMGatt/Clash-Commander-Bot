# Brief: "#1 Clan" command center identity (draft, not approved, nothing uploaded)

- **For:** Bryen's Clash of Clans Discord. Should read as a competitive command center, not a fan page.
- **Must stay:** every existing channel, role and permission; the server name; the bot's card wording and numbers.
- **Bryen likes** (Mongo `prefs:creative:bryen`, read 2026-12-05): build on what exists; personality, not bare lists; default colours for navigation with a restrained accent ("i dont wnat shit all over the place").
- **Rejected elsewhere:** "too plain", looks that lose the subject's personality.
- **Good when:** icon reads at 48 px, banner works with Discord's name over it, each card says where its data comes from, one accent used sparingly.
- **Version looked at:** this branch (`gw/clash-commander-1204`), cards rendered from the API fixtures by `npm run preview`.

Reference: `D:/Code/_tools/discord-builder/assets/_src/designs.mjs` and `assets/README.md` (The Fellowship / Workshop identity). Taking: the method (procedural SVG drawn in code, fixed seeds, layered ridge silhouettes with one bright disc, banner without text, palette of ink + one accent) and the embed-style rule (one colour per card kind). Not taking: its wizard motifs. The Clash motifs here (palisade, watchtower, war standards, shield with a numeral) are generic and drawn from scratch; no Supercell artwork, logos or fonts.

Look: ink `#0E1014`, iron `#2B2F36`, bone `#ECE6D8`, one accent (Forge gold `#E8A33D` or War crimson `#D64545`); section bars war `#D64545`, league `#8B5CF6`, capital `#2FA39A`. No gradients, glow or glass.

Not checked: real Discord rendering (the page uses a mock frame), PNG export at Discord's upload sizes, the live clan's real data.
