# Server audit: #1 Clan

Source: state file server/fixtures/clan.state.json. Read-only. Guild 1179146733763186688.

**3** categories, **5** channels, **7** roles, **3** bots.

## Leadership roles (kept exactly as they are)

- **Leader** (position 9): ADMINISTRATOR
- **Co-Leader** (position 8): KICK_MEMBERS, BAN_MEMBERS, MANAGE_CHANNELS, MANAGE_GUILD, MANAGE_MESSAGES, MANAGE_ROLES
- **Elder** (position 7): MANAGE_MESSAGES

## Bots

- **Gandalf** (the bot that ran this audit): no management permissions
- **Clash Commander**: MANAGE_ROLES
- **Old Stats Bot**: ADMINISTRATOR

## @everyone can

CREATE_INSTANT_INVITE, ADD_REACTIONS, VIEW_CHANNEL, SEND_MESSAGES, EMBED_LINKS, ATTACH_FILES, READ_MESSAGE_HISTORY, MENTION_EVERYONE, USE_EXTERNAL_EMOJIS, CONNECT, SPEAK, CHANGE_NICKNAME, USE_APPLICATION_COMMANDS, CREATE_PUBLIC_THREADS, SEND_MESSAGES_IN_THREADS

## Channels and permission overwrites

### Text Channels
- **#general** (text): Clan chat
- **#war-chat** (text)
- **#announcements** (text)
  - @everyone: deny SEND_MESSAGES

### Leadership
- category · @everyone: deny VIEW_CHANNEL
- category · Co-Leader: allow VIEW_CHANNEL
- **#leaders-only** (text)
  - @everyone: deny VIEW_CHANNEL
  - Co-Leader: allow VIEW_CHANNEL

### Voice Channels
- **🔊 General** (voice)

## Things to look at

- @everyone has MENTION_EVERYONE
- Bot "Old Stats Bot" has Administrator

## What this audit cannot see

- Members are not listed (the audit never reads the member list).
- Bots are found from their managed roles; a bot with no role of its own is not seen.
- Whether each bot is online or still works cannot be read from the API.

