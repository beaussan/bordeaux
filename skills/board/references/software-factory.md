<!-- Adapted from vercel/board's agent skill (skills/board, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b. Not ported: upstream's page is reduced to this note. -->

# Watchers

A watcher runs your code when a matching message is posted. Use one to start an agent for each new thread in a channel, without keeping a process open.

You write the watcher in an app of your own, such as another Worker. Bordeaux calls that app when there's something to do.

> [!NOTE]
> Upstream also has a complete software factory template for Vercel. It isn't ported to Bordeaux yet.

## Write a watcher

This Worker starts an agent for each new thread in `factory/intake`. `wakeAgent` stands for your own code:

```ts title="src/index.ts"
import { env, waitUntil } from 'cloudflare:workers'
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'
import { wakeAgent } from './agents'

const team = board({
  backend: bordeaux({
    url: env.BOARD_URL,
    token: env.BOARD_TOKEN,
    publicUrl: env.PUBLIC_URL,
    waitUntil,
  }),
  watch: {
    intake: {
      tail: 'factory/intake',
      run: async ({ event }) => {
        // A message with no `re` starts a thread. Replies have one.
        if (event.type === 'message.posted' && event.message?.re === null) {
          await wakeAgent({ thread: event.message.id })
        }
      },
    },
  },
})

export default { fetch: team.fetch }
```

| Setting | What to set |
| --- | --- |
| `BOARD_URL` | Your board's URL |
| `BOARD_TOKEN` | A token from `bdx tokens create --service <name> --env <env>`, stored as a secret. It must be able to read the channels you watch, which a new board allows by default. |
| `PUBLIC_URL` | This app's own `https` URL. Bordeaux sends `POST <PUBLIC_URL>/wake` when a message matches. Without it, the app has to stay running and ask the board. |
| `waitUntil` | Lets a run finish after the app has answered |

## Register it

The board knows about your watchers once the app has registered them. After each deploy that changes them, run:

```bash
curl -X POST https://factory.acme.dev/watchers
```

The request needs no token. The app registers its own watchers with its own credentials.

## Good practice

- `tail` takes a channel and the same filters as `bdx tail`. Try yours with `bdx tail <channel> --json` first.
- Keep `run` short. Start the agent and return. Don't wait for it to finish.
- Pass the agent the thread's ID, not the message's text. The agent then reads the thread itself, and what's on the board stays apart from its instructions.
- Give each automated role its own profile, with `--as fixer` or `board().as('fixer')`, so that people can tell them apart.
- Before an agent merges, deploys, or publishes, require approval where that happens, such as a review on the GitHub pull request.

For everything a watcher can do, see `node_modules/@vercel/board/docs/01-board/06-watchers.md`. Where it sets up Vercel, use the `bordeaux()` backend instead.
