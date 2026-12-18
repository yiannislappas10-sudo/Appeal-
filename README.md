# Appeal

A Discord appeal and ticket management bot built with TypeScript, discord.js Components V2, PostgreSQL, and a private persistent archive.

## Railway setup

1. Deploy this repository as a Railway service (Node.js 22+).
2. Add a PostgreSQL service, then add `DATABASE_URL` using the Railway private reference `${{Postgres.DATABASE_URL}}`.
3. Mount a persistent volume at `/data` and set `DATA_DIR=/data`.
4. In the Discord Developer Portal, create an application and bot, enable **Message Content Intent**, and invite it using the `bot` and `applications.commands` scopes. Grant View Channels, Manage Channels, Manage Roles (for channel permission overwrites), Send Messages, Read Message History, Attach Files, and Manage Messages. Keep the bot role above configured roles where necessary. Administrator is not required.
5. Set `DISCORD_TOKEN` directly in Railway's **Variables** tab. Never put it in Git, chat, or a public file.
6. Optionally add `DISCORD_GUILD_ID` for immediate registration in a test server; otherwise commands register globally.
7. Deploy, check that the logs say Appeal is ready, then run `/ticket-manager` as the server owner or administrator.

The bot initializes its database automatically. Run only one replica. No public HTTP endpoint is needed.

## Ticket Manager

Create independently configurable ticket openers, preview and publish them, edit their title, description, welcome message, questionnaire, accent color and button label, duplicate or disable them, and configure staff roles, category, claim requirement, per-user ticket limit and cooldown.

In Permissions & Archives, assign management roles, an optional **private** archive channel and an optional archive category. The archive category does not automatically grant channel access. Vote Settings controls quorum, majority percentage and deadline.

## Commands

| Command | Actions |
|---|---|
| `/ticket-manager` | Configure panels, permissions and archives |
| `/ticket` | manage, respond, claim, unclaim, transfer, add, remove, close, force-close, reopen, lock, unlock, rename, priority, note, escalate, info, move |
| `/vote` | start, cast, results, end, recuse, verdict, opinion, opinions |
| `/archive` | history, export, delete, attachment |

The dashboard retains all ticket actions. Force Close is management-only and requires a reason. It ends active voting; if the Discord channel is confirmed deleted, it stores a clearly labeled partial TXT archive with available case records. It never silently closes a channel the bot cannot hide due to missing permissions.

## Confidentiality and archival behavior

- Access is denied to @everyone and explicitly granted to the appellant, added participants, authorized reviewers and management. Discord server owners and Administrator permission can bypass channel restrictions; do not grant Administrator to untrusted staff.
- Staff opinions and votes are never sent into the appellant's ticket. Reviewers see anonymous opinions and aggregate results. Management sees voter identities and reasoning via ephemeral responses and a private TXT attachment.
- Management retains final authority. A verdict records the recommendation, reason, and whether it overrides the vote. Abstentions count toward quorum but not the decisive majority. Decisions are not automatically enforced as Discord bans/unbans.
- Closing hides the case from reviewers and participants, saves a plain TXT transcript of accessible message history, and attempts to save each attachment (up to 25 MiB each) to the mounted volume. Deleted messages cannot be recovered; failed attachment downloads are recorded in the archive. If configured, the bot uploads the TXT to the private archive channel. Internal audit, notes, opinions and votes are separate management-only TXT exports.
- Deletion permanently deletes only a closed Discord channel; database records and saved files are kept. Reopening retains earlier transcript snapshots. Retention and deletion of stored personal data must be managed by the operator according to applicable policy. Set Railway backups for the Postgres database and archive volume.
- Review your server role assignments and test permissions using non-admin test accounts before using real cases. The archive volume is not published as a website.

## Development

```sh
npm ci
npm run check
npm test
npm start
```

Local tests cover role and channel permission construction, lock/close/remove behavior, vote recommendations, command registration definitions, Components V2 payload structure, naming and same-ticket serialization. Live Discord interaction and Railway integration tests require actual credentials and a test guild.

## Web control panel

The Discord bot and dashboard run in the same service on port 8080 (or PORT).
Create a Railway public domain pointing at that port, set DASHBOARD_URL to its
HTTPS origin, add DISCORD_CLIENT_SECRET directly to Railway, and register
DASHBOARD_URL + /auth/callback as a redirect URI in the bot application's Discord
OAuth2 settings. The client ID is the running bot application's ID. The web
server continues to run even when OAuth is unconfigured; login fails closed.

After Discord login, only servers where the bot and user are members are listed.
Every request checks current Discord membership and roles. Management-only
features include panel configuration and publishing, role/command controls,
message titles, audit logs, private transcript and attachment downloads, and
individual vote identities. Authorized reviewers only see their assigned
roles' open cases, aggregate voting, and anonymous opinions. Case actions reuse
the Discord bot's existing action paths. Sessions expire after eight hours,
use hashed random tokens and secure HTTP-only cookies, and mutations require a
same-origin request and a session-specific CSRF token. No secrets are sent to
the browser. Management role changes require server owner/administrator.

The dashboard adds non-destructive schema migrations automatically. The live
panel preview approximates the Components V2 layout; Discord determines actual
appearance. The current bot supports four customizable notification titles,
plus per-panel text, image, question, button label and color. The Discord
server owner remains responsible for ensuring existing archived files and
archive channels retain appropriate access when management roles change.
