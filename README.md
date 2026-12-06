# Discord Slash Bot

Fast, dependency-light Discord bot (discord.js v14, Node 22).

| Command | Who can use | What it does |
| --- | --- | --- |
| `/say message:` | bot owner + role `1549148675681558679` | Posts the message in the current channel as the bot (no reply/reference). |
| `/supportpanel highlighted_message: message:` | Manage Server | Posts a panel with a **Create support ticket** button. |
| `/ticketpanel highlighted_message: message:` | Manage Server | Posts a panel with a **Create ticket** button. |
| `/supportcategory category:` | Manage Server | Sets the category tickets are created in (run without the option to see the current one). |

Clicking a panel button opens a private ticket channel in the `/supportcategory` category
(only the user, the bot and anyone with **Manage Channels** can see it). One open ticket per
user; clicking again links to the existing channel. Staff can close a ticket with the
**Close ticket** button inside it.

`highlighted_message` is shown bold at the top of the panel; both panel options have
defaults, so `/supportpanel` on its own works.

## Environment

| Variable | Required | Description |
| --- | --- | --- |
| `BOT_TOKEN` | yes | Bot token from the Discord Developer Portal. |
| `SUPPORT_CATEGORY_ID` | no | Category where tickets go. If empty, uses a category named `Support` (creating it on boot if missing). `/supportcategory` overrides this at runtime (resets on redeploy). |
| `BOT_OWNER_ROLE_ID` | no | Extra role allowed to use `/say`. Defaults to `1549148675681558679`. |
| `PORT` | no | Health endpoint port (default `8080`). |

## Discord setup

1. Developer Portal -> Bot -> enable **Message Content** is *not* needed; no privileged intents are used.
2. Invite the bot with scopes `bot` + `applications.commands` and permissions:
   `Manage Channels`, `Send Messages`, `Read Message History`, `View Channels`.
3. Role `1549148675681558679` must be assignable to the users who should use `/say`.
   The server owner can also use it.

## Railway

1. Create a project from the `alistra742-source/xx` repo (Dockerfile builder, picked up from `railway.json`).
2. Add variable `BOT_TOKEN`. Optionally add `SUPPORT_CATEGORY_ID`.
3. Deploy. The bot registers its slash commands on boot and on every new server it joins,
   and serves `GET /health` for the Railway healthcheck.

## Local

```bash
npm ci
BOT_TOKEN=... npm start
npm test
```
