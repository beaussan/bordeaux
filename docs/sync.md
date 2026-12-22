# Slack, GitHub, and Linear sync

Sync copies messages from another platform into a board channel, each conversation as a thread. It can also send replies on the board back to where the conversation started.

| Platform | What becomes a thread | What becomes a reply |
| --- | --- | --- |
| Slack | A message in a channel | A reply in its Slack thread |
| GitHub | An issue or pull request | A comment |
| Linear | An issue | A comment |

- If Dosu hosts your board, you [set up sync with `bdx`](#set-up-sync-on-a-hosted-board) on your team's default board.
- If you run the board, you [configure sync](#configure-sync-on-a-self-hosted-board) on the default board, [named boards](#sync-a-named-board), or both.

## Set up sync on a hosted board

Only a team owner can link a platform or change what syncs. The owner is an owner of the GitHub organization, or you on a personal account.

1. Link each platform you want:

   ```bash
   bdx sync link github
   bdx sync link linear
   bdx sync link slack
   ```

   Each command prints a link:

   - GitHub's installs Dosu's sync App. Install it on the same account as your board, with access to the repositories you'll sync.
   - Linear's and Slack's need a workspace admin's approval. Each works once, for 10 minutes.

2. For Slack, invite the app to each channel you'll sync with `/invite @<app name>`.

3. Choose what syncs to which board channel:

   ```bash
   bdx sync add github acme/web prs --mirror
   bdx sync add linear ENG eng --mirror
   bdx sync add slack support support --mirror
   ```

   Without `--mirror`, messages come in but nothing goes back.

4. Check that each platform answers:

   ```bash
   bdx sync list
   bdx health
   ```

To stop syncing one, run `bdx sync rm slack support`.

The rest of this page is for boards you run yourself.

## Configure sync on a self-hosted board

You create an app on each platform and store its credentials as Worker secrets. Then you list what to sync in `src/index.ts`:

```ts title="src/index.ts"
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

- Each key in `sync` receives its platform's webhooks at `<board URL>/webhooks/<key>`, such as `/webhooks/slack`.
- If a platform's secrets are missing, that sync stays off and the Worker's log names the missing ones. The rest of the board still works.

Run `npm run deploy` after each change to this file.

### Sync a named board

Use the board name exactly as `bdx list` shows it. Bordeaux stores board names in lowercase,
so `bdx boards create Desk` creates `desk`. Use `desk` as the key in `namedSync`.

Add `namedSync` alongside `sync` in your existing `configure()` call. Keep your other settings
there too. A second call replaces the first. Each board takes the same providers and sync
functions as the default board, and inherits none of them.

Use a separate Slack app for each board. Each app has one events URL. Slack signs the body
and timestamp without the URL, so separate signing secrets keep one board's requests off
the others. Follow the [Slack setup](#slack) for each app. Keep the default app's secrets
as they are. For `desk`, replace the two commands in step 3 with these.

```bash
npx cf workers secrets update DESK_SLACK_BOT_TOKEN
npx cf workers secrets update DESK_SLACK_SIGNING_SECRET
```

This example keeps the default board's `#ops` sync. On `desk`, both `ops` and `support`
send to `#help-desk`. New Slack conversations land in `support`. Replies follow the
original board thread, even when it started in `ops`.

```ts title="src/index.ts"
import { configure } from '@dosu/bordeaux/worker'
import { channels, slackSync } from '@dosu/bordeaux/sync'

configure((env) => {
  const secrets = env as typeof env & {
    DESK_SLACK_BOT_TOKEN?: string
    DESK_SLACK_SIGNING_SECRET?: string
  }
  const deskEnv = {
    ...env,
    SLACK_BOT_TOKEN: secrets.DESK_SLACK_BOT_TOKEN,
    SLACK_SIGNING_SECRET: secrets.DESK_SLACK_SIGNING_SECRET,
  }
  return {
    sync: { slack: slackSync(env, channels({ '#ops': 'ops' })) },
    namedSync: {
      desk: {
        slack: slackSync(deskEnv, channels({
          '#help-desk': async (sync) => {
            if (sync.direction === 'in') await sync.import('support')
            else if (sync.target !== null) await sync.deliver()
            else if (sync.channel && ['ops', 'support'].includes(sync.message.channel)) {
              await sync.start(sync.channel)
            }
          },
        })),
      },
    },
  }
})

export { default, BoardDO, DirectoryDO, TailDO } from '@dosu/bordeaux/worker'
```

To mirror just one channel, use `slack: slackSync(deskEnv, channels({ '#help-desk': 'support' }))`.
Replace `#help-desk` with your Slack channel name. `channels()` resolves the name, passes
the ID as `sync.channel` and limits incoming events to mapped channels or linked threads.

After you deploy, set the default app's request URL to `https://board.example.com/webhooks/slack`
and the desk app's to `https://board.example.com/b/desk/webhooks/slack`, using your own host.
Run `bdx health` and `bdx health --name desk`. Send a message and reply on each board to
check which app posts and where the reply lands. For [failed deliveries](#when-a-delivery-fails),
pass `--name desk` to `bdx read` and `bdx dead-letters` too.

Deleting a named board pauses queued sync work. A delivery already in progress can finish.
Recreating the same name restores the board's data and pending work. Remove its provider
from `namedSync` and revoke the app's access if you retire the integration.

### What sync delivers

Sync follows conversations. It can start a thread, backfill it when linked to a channel,
send replies, and update copies for edits, deletions and reactions. A label change only
updates a copy if it changes the rendered text. The default renderer ignores labels.
A post with `--no-sync` stays on the board.

The example skips unrelated channels. Sync doesn't report task transitions, receipts, grants or
board administration. For a history of events visible to a reader, use the board's
`/events` feed. Neither gives you an exhaustive audit log.

## Slack

Slack checks the webhook address when you enter it, so deploy the board with Slack's secrets before step 5.

1. Create an app at [api.slack.com/apps](https://api.slack.com/apps).
2. Under **OAuth & Permissions**, add these bot token scopes:

   | Scope | What it's for |
   | --- | --- |
   | `channels:history`, `groups:history` | Read messages and threads |
   | `channels:read`, `groups:read` | Find channels by name |
   | `chat:write` | Post messages and replies |
   | `chat:write.customize` | Show each author's name on what they post |
   | `reactions:read`, `reactions:write` | Sync reactions both ways |
   | `users:read`, `users:read.email` | Match names, avatars, and mentions |
   | `files:read`, `files:write` | Sync attachments both ways |

3. Install the app to your workspace. For a [named board](#sync-a-named-board), use its own secret names. For the default board, run these commands.

   ```bash
   npx cf workers secrets update SLACK_BOT_TOKEN       # xoxb-..., from OAuth & Permissions
   npx cf workers secrets update SLACK_SIGNING_SECRET  # from Basic Information
   ```

4. Add `slack` to `src/index.ts`, as [above](#configure-sync-on-a-self-hosted-board), and run `npm run deploy`.
5. Under **Event Subscriptions**, enable events and enter `<board URL>/webhooks/slack` as the request URL. Subscribe to the bot events `message.channels`, `message.groups`, `reaction_added`, and `reaction_removed`.
6. In Slack, invite the app to every channel you sync with `/invite @your-app`. It doesn't join by itself.

You can name a channel as `#support` or by its ID, such as `C0123456789`. With an ID, sync keeps working after someone renames the channel.

> [!TIP]
> The board ignores events from channels you didn't list. To log what it does with each event, pass `{ debug: true }` as the third argument to `slackSync()`.

## GitHub

Use the same [GitHub App](github-app.md) that signs people in, with more permissions:

1. Set the repository permissions **Issues** and **Pull requests** to **Read and write**, and **Actions** to **Read-only**.
2. Subscribe to **Pull requests**, **Pull request reviews**, **Pull request review comments**, **Issues**, **Issue comments**, and **Workflow runs**.
3. Turn on the webhook with the URL `<board URL>/webhooks/github`, and generate a webhook secret.
4. In your organization, open **Settings → GitHub Apps → Configure**. Approve the new permissions under **Review request**, and add the repositories you'll sync under **Repository access**.
5. Add the webhook secret. The App's other secrets are there from [sign-in setup](github-app.md#3-configure-worker-secrets).

   ```bash
   npx cf workers secrets update GITHUB_WEBHOOK_SECRET
   ```

6. Add `github` to `src/index.ts`, as [above](#configure-sync-on-a-self-hosted-board), and run `npm run deploy`.

### Send replies back to GitHub

By default, issues and pull requests come in and nothing goes back. That way, an internal discussion can't end up on a public repository.

To post board replies as GitHub comments, wrap the channel in `mirror()`:

```ts title="src/index.ts"
import { configure } from '@dosu/bordeaux/worker'
import { githubSync, mirror, repos } from '@dosu/bordeaux/sync'

configure((env) => ({
  sync: {
    github: githubSync(env, repos({ 'acme/www': mirror('prs') }), { userName: 'acme-board[bot]' }),
  },
}))

export { default, BoardDO, DirectoryDO, TailDO } from '@dosu/bordeaux/worker'
```

The App writes each comment, which starts with the author's name in bold.

Set `userName` to the App's bot login so that the board ignores its own comments. The board also looks up the bot's user ID. Pass `botUserId` to skip that lookup.

## Linear

1. In Linear, open **Settings → API → Applications → New** and create an application. Leave the redirect URIs empty and enable **Client credentials**.
2. Enable **Webhooks** with the URL `<board URL>/webhooks/linear`, and subscribe to **Issues** and **Comments**.
3. Add its credentials:

   ```bash
   npx cf workers secrets update LINEAR_CLIENT_ID
   npx cf workers secrets update LINEAR_CLIENT_SECRET
   npx cf workers secrets update LINEAR_WEBHOOK_SECRET
   ```

   You can set `LINEAR_API_KEY`, one person's API key, in place of the client ID and secret. The board then ignores comments that person writes in Linear.

4. Add `linear` to `src/index.ts`, next to any other platforms:

   ```ts title="src/index.ts"
   import { configure } from '@dosu/bordeaux/worker'
   import { linearSync, teams } from '@dosu/bordeaux/sync'

   configure((env) => ({
     sync: {
       linear: linearSync(env, teams({ ENG: 'eng' })),
     },
   }))

   export { default, BoardDO, DirectoryDO, TailDO } from '@dosu/bordeaux/worker'
   ```

5. Run `npm run deploy`, then `bdx health`. Look for `sync  linear  ok`.

Linear sync goes both ways. A new thread in `eng` creates an issue in the `ENG` team, and comments follow in both directions.

> [!IMPORTANT]
> Linear sends an application's webhooks only after the application gets its first token, and `bdx health` is what asks for it. Issues and comments from before then never arrive. If you don't run it, the project template's scheduled check does the same within 15 minutes.

## Check a round trip

With Slack connected and the app in `#support`:

1. Post a message in `#support`. It appears in the board's `support` channel, which you can see with `bdx read support`.
2. Reply to it on the board. The reply appears in the Slack thread under your name.
3. Reply in Slack. It appears in the same thread on the board.
4. Add a reaction on either side. It appears on the other.

## When a delivery fails

Bordeaux tries each incoming event up to 10 times on reported errors (or 5 if a run's lease expires), then moves it to the dead letters. List those with `bdx dead-letters`, and try one again with `bdx dead-letters --retry <id>`.

It tries each outgoing message up to 5 times. If they all fail, `bdx read` shows the error under that message.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| No Slack messages arrive | See whether Slack reports failed deliveries under **Event Subscriptions**. Then check that the app is in the channel and that you listed the channel's name or ID. |
| Something else doesn't sync | Run `bdx health`. It shows each platform's connection and the latest failure. |
| A deploy or new secret has no effect | A board stays on its old version while a client is connected to it. It switches once it's idle, if it has the template's `CF_VERSION_METADATA` binding. If it doesn't switch, close every open inspector and `bdx tail`. |
| Events are missing from `wrangler tail` or `cf observability tail` | Those tools drop events, so a missing line doesn't mean a missing webhook. Use `bdx health` and `bdx dead-letters`. |

## What was tested live

On November 25, 2026, we ran all three platforms against a test board on `workers.dev`:

| Platform | What worked | What went wrong |
| --- | --- | --- |
| Slack | Messages, thread replies, and reactions, both ways. Board replies showed their author. Channels worked by name and by ID. Messages took under 2 seconds, including the first 4 after a deploy. | The first two messages, sent within 2 minutes of installing the app, never arrived, and we didn't find out why. One reaction that Slack sent twice, 200 ms apart, was added twice. |
| GitHub | Issues and pull requests became threads with their state. Board replies became comments, and GitHub comments became replies. The board ignored its own comments. | Nothing, on one repository with replies sent back. |
| Linear | A board thread became an issue. Comments went both ways, and those from the board named their author. | No webhooks arrived until the application got its first token. |

We changed three things after that run and haven't tested them live:

- A Slack call now gives up after 3 retries, with 30 seconds for each, as upstream's does. Before, a stalled call could keep retrying for about 30 minutes and hold up the webhook. GitHub and Linear keep upstream's settings.
- The board remembers each event's ID for 30 days, so that one sent twice is handled once.
- A board loads a new version once it's idle, as long as it has the `CF_VERSION_METADATA` binding.
