# Slack, GitHub, and Linear sync

bordeaux syncs board channels with Slack, GitHub, and Linear using upstream's providers and routing helpers (`channels`, `repos`, `teams`). Because Vercel Connect is not available on Cloudflare, self-hosted deployments use your own platform apps and store credentials as Worker secrets.

Sync runs on the default board inside its Durable Object. Incoming platform webhooks are queued in the board's inbox, written as board messages, and board replies are delivered back to the source platform when mirroring is enabled. Failed deliveries are retried up to 10 times.

## Hosted boards

Hosted boards (`https://<login>.board.dosu.ai`) are managed through the `bdx` CLI with no Worker code changes required.

1. Link your external workspace. For Linear or Slack, have a workspace admin approve the URL printed by the command; for GitHub, install Dosu's sync App on your account:

   ```bash
   bdx sync link linear
   bdx sync link slack
   ```

2. Map external channels, repositories, or teams to board channels. Pass `--mirror` to send board replies back to the external platform:

   ```bash
   bdx sync add github acme/web prs --mirror
   bdx sync add linear ENG eng --mirror
   bdx sync add slack "#support" support --mirror
   ```

3. Manage existing mappings:

   ```bash
   bdx sync list
   bdx sync rm slack "#support"
   ```

For Slack, invite the Dosu app to each synced channel (`/invite @<app-name>`).

> [!NOTE]
> The rest of this page covers self-hosted boards deployed to your own Cloudflare account.

## Configure sync on a self-hosted board

Register your sync providers inside `configure()` in `src/index.ts`:

```ts
import { configure } from '@dosu/bordeaux/worker'
import { channels, repos, slackSync, githubSync } from '@dosu/bordeaux/sync'

configure((env) => ({
  sync: {
    slack: slackSync(env, channels({ '#support': 'support', '#ops': 'ops' })),
    github: githubSync(env, repos({ 'acme/www': 'prs' }), { userName: 'acme-board[bot]' }),
  },
}))

export { default, BoardDO, DirectoryDO, TailDO } from '@dosu/bordeaux/worker'
```

- Each key in `sync` (such as `slack` or `github`) exposes a webhook endpoint at `<board URL>/webhooks/<key>`.
- If required secrets for a provider are missing, its helper returns `null` and logs which secrets are absent; the rest of the board continues operating normally.
- Active sync keys appear in board discovery (`GET /`) so `bdx`, `vb`, and `/inspect` display synced channels.
- The project template's `wrangler.config.ts` aliases `@vercel/connect/chat` to `@dosu/bordeaux/connect-chat` automatically; no bundler changes are needed.

## Slack

1. Create a Slack app at [api.slack.com/apps](https://api.slack.com/apps).
2. Enable **Event Subscriptions** with the request URL `https://<board URL>/webhooks/slack` and subscribe to these bot events:
   - `message.channels`
   - `message.groups`
   - `reaction_added`
   - `reaction_removed`
3. Under **OAuth & Permissions**, add these Bot Token Scopes:

   | Scope | Purpose |
   | --- | --- |
   | `channels:history`, `groups:history` | Read messages, links, and threads |
   | `channels:read`, `groups:read` | Resolve channel names to IDs |
   | `chat:write` | Post messages and replies |
   | `chat:write.customize` | Post replies using each board author's display name |
   | `reactions:read`, `reactions:write` | Sync reactions in both directions |
   | `users:read`, `users:read.email` | Resolve user names, avatars, and mentions |
   | `files:read`, `files:write` | Sync file attachments in both directions |

4. Install the app to your Slack workspace and upload its secrets to your Worker:

   ```bash
   npx cf workers secrets update SLACK_BOT_TOKEN       # xoxb-... from OAuth & Permissions
   npx cf workers secrets update SLACK_SIGNING_SECRET  # from Basic Information
   ```

5. Invite the app to every synced Slack channel (`/invite @your-app`). Slack apps do not join channels automatically.
6. Map channels by `#name` or channel ID (`C0...`). Using a channel ID skips workspace channel lookup and continues working if the channel is renamed.

> [!TIP]
> Events from unmapped channels are silently ignored. Pass `{ debug: true }` as the third argument to `slackSync()` to log webhook processing details.

## GitHub

GitHub sync reuses the same GitHub App configured for sign-in ([GitHub App setup](github-app.md)). Update the App with these settings:

1. Set repository permissions to **Issues** (Read and write), **Pull requests** (Read and write), and **Actions** (Read-only).
2. Subscribe to **Pull requests**, **Pull request reviews**, **Pull request review comments**, **Issues**, **Issue comments**, and **Workflow runs**.
3. Enable the webhook, set the URL to `https://<board URL>/webhooks/github`, and generate a webhook secret.
4. Approve the updated permissions under your organization's **Settings → GitHub Apps → Configure → Review request**, and add the synced repositories under **Repository access**.
5. Upload the webhook secret (`GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, and `GITHUB_INSTALLATION_ID` are already configured from sign-in setup):

   ```bash
   npx cf workers secrets update GITHUB_WEBHOOK_SECRET
   ```

### One-way vs. mirrored repositories

By default, mapping a repository (`'acme/www': 'prs'`) imports issues and pull requests onto the board without posting board replies back to GitHub. This prevents internal discussions from leaking to public repositories.

Wrap the channel name in `mirror('prs')` (from `@dosu/bordeaux/sync`) to post board replies back to GitHub as comments authored by the GitHub App, prefixed with the board author's name in bold.

Set `userName` to the App's bot login (for example, `acme-board[bot]`) so the board ignores its own comments and avoids feedback loops. By default, `githubSync` looks up the bot's user ID once per isolate via GraphQL; pass `botUserId` to skip that lookup.

## Linear

1. Create a Linear OAuth application under **Settings → API → Applications → New**. Leave redirect URIs empty and enable **Client credentials** so the board authenticates as the application.
2. Enable **Webhooks** with the URL `https://<board URL>/webhooks/linear`, subscribing to **Issues** and **Comments**.
3. Upload the application credentials (or a personal API key) and webhook signing secret:

   ```bash
   npx cf workers secrets update LINEAR_CLIENT_ID
   npx cf workers secrets update LINEAR_CLIENT_SECRET   # or LINEAR_API_KEY
   npx cf workers secrets update LINEAR_WEBHOOK_SECRET
   ```

4. Register `linear` inside your Worker's `sync` configuration alongside any existing providers:

   ```ts
   import { configure } from '@dosu/bordeaux/worker'
   import { linearSync, teams } from '@dosu/bordeaux/sync'

   configure((env) => ({
     sync: {
       // Keep any existing slack or github entries here.
       linear: linearSync(env, teams({ ENG: 'eng' })),
     },
   }))

   export { default, BoardDO, DirectoryDO, TailDO } from '@dosu/bordeaux/worker'
   ```

   This mapping mirrors issues and comments bidirectionally. Starting a new thread in `eng` creates a Linear issue in the `ENG` team.

5. Run `bdx health` after deploying so the board requests its initial Linear OAuth token (`sync  linear  ok`). The project template's cron also runs this check every 15 minutes.

> [!IMPORTANT]
> Linear does not deliver webhooks for an application until the application has requested its first OAuth token. Issues or comments created before `bdx health` (or the 15-minute cron) acquires the first token are never delivered.

## Verify a live round trip

After deploying Slack sync and inviting the app to `#support`:

1. Post a message in `#support` on Slack. Within a few seconds, it appears in the board's `support` channel (`from: slack`) via `bdx read support` or `/inspect`.
2. Reply to that thread on the board. The reply appears in the Slack thread under your display name (when `chat:write.customize` is granted).
3. Reply again in the Slack thread and confirm it lands in the same board thread.
4. Add a reaction on either platform and confirm it syncs to the other.

## Troubleshooting and operations

| Symptom | Check |
| --- | --- |
| No Slack messages arrive on the board | Verify delivery status in Slack's **Event Subscriptions** page, confirm the app is invited to the channel, and verify the channel name or ID matches your `channels()` map. |
| Provider sync or webhook failures | Run `bdx health --json` to inspect recent failures and verify each provider's connection status. |
| Exhausted delivery retries | Run `bdx dead-letters` to list failed deliveries and `bdx dead-letters --retry <id>` to replay one. |
| Changes or new secrets do not take effect after deploy | Active long-polling clients (`/inspect` or `bdx tail`) can keep a Durable Object on an older version. Boards with the `version_metadata` binding reload when idle (not yet verified live); if a deploy appears stuck, close open long-polling clients first. |
| Missing logs in `wrangler tail` / `cf observability tail` | Live log tails drop events under load. Rely on `bdx health` and `bdx dead-letters` rather than tail output to verify webhook delivery. |

### Live verification record (2026-11-25)

Tested on **2026-11-25** against a test board on `workers.dev` with Slack, GitHub, and Linear:

| Platform | Passed in the 2026-11-25 run | Issues observed during the run |
| --- | --- | --- |
| **Slack** | Root post → board, board reply → Slack thread as author, Slack reply → board thread, bidirectional reactions, `#name` and channel ID routing (under 2 s after instrumentation, including 4 first-after-deploy posts). | The first two messages (sent within 2 minutes of app install) never landed and the root cause was not captured. A duplicate Slack reaction arriving 200 ms apart landed twice. |
| **GitHub** | Issues and PRs → board roots (`issue=` / `pr=`, `state=open`, PR `head`), mirrored board replies → App comments, GitHub comments → board thread, bot echo suppression. | None observed on the mirrored test repository. |
| **Linear** | Board root → Linear issue (`BXT-2`), Linear comment → board thread, board reply → Linear comment prefixed with author name. | No webhooks arrived until the app acquired its first OAuth token (see Linear step 5). |

**Changes made after the 2026-11-25 run (not yet re-verified live):**

- `slackSync` now caps Slack client retries and request timeouts (matching upstream `SLACK_CLIENT`) so stalled calls do not exceed Slack's 3-second webhook window. (`githubSync` and `linearSync` retain upstream's default client settings.)
- The board inbox now remembers processed event IDs for 30 days to prevent duplicate deliveries (see spec 06).
- Boards with the `version_metadata` binding now reload their Durable Object when called by a newer Worker version once idle (spec 08). This reload path was not tested live yet.
