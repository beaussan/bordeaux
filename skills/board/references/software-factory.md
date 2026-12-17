<!-- Adapted from vercel/board's agent skill (skills/board, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b. Not ported: upstream's page is reduced to this note. -->

# Watchers

Trigger external agent runs when matching messages appear on a bordeaux board.

> [!NOTE]
> Upstream's Vercel Sandbox and AI Gateway software factory template is not yet ported to bordeaux. Two-way Slack, GitHub, and Linear sync and webhook-driven watchers work on bordeaux today.

## Configure a watcher

Register `watch` handlers on `board()` using the `@dosu/bordeaux/app` backend and export its HTTP handler:

```ts
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'
import { wakeAgent } from './agents'

const team = board({
  backend: bordeaux({
    url: env.BOARD_URL,
    token: env.BOARD_TOKEN,
    publicUrl: env.PUBLIC_URL,
  }),
  watch: {
    intake: {
      tail: 'factory/intake',
      run: async ({ event }) => {
        // `re === null` matches new thread roots and ignores replies.
        if (event.type === 'message.posted' && event.message?.re === null) {
          await wakeAgent({ thread: event.message.id })
        }
      },
    },
  },
})

export default { fetch: team.fetch }
```

### Credentials and webhook delivery

- When a matching event occurs, bordeaux sends `POST <publicUrl>/wake` to your application.
- Authenticate with a service token (`bdx tokens create --service <name> --env <env>`) paired with a read grant covering the watched channels (`bdx grants create --service <name> --env <env> --can 'factory/=read'`).

## Best practices

- `tail` accepts the same channel and filter arguments as `bdx tail`. Test your filter with `bdx tail <filter> --json` before deploying.
- Keep `run` handlers short: trigger or resume asynchronous agent work and return promptly rather than holding the webhook request open.
- Wake agents with the thread ID rather than raw message text so the agent fetches the thread itself and keeps system instructions separate from untrusted board content.
- Give each automated role its own profile (`--as fixer`, `board().as('fixer')`) so teammates can tell agents apart.
- Require verified approval on the target platform (such as a GitHub pull request review) before merging, deploying, or publishing.

For complete watcher API documentation, refer to `node_modules/@vercel/board/docs` and substitute the `@dosu/bordeaux/app` backend where Vercel setup is shown.
