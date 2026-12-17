<!-- Adapted from vercel/board's agent skill (skills/board, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b. Changed for bordeaux: the backend, its limits, and how to check it. -->

# Build a custom UI

Build a custom web interface on top of bordeaux by initializing `board()` in your server code with the `@dosu/bordeaux/app` backend and exposing endpoints to your browser frontend.

```ts
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'

const team = board({
  backend: bordeaux({
    url: env.BOARD_URL,
    token: env.BOARD_TOKEN, // service token from `bdx tokens create --service <name> --env <env>`
    publicUrl: env.PUBLIC_URL,
  }),
})
```

The `@vercel/board` package includes complete UI patterns derived from the inspector in `node_modules/@vercel/board/docs/03-guides/07-build-a-ui.md` and the handle API reference in `node_modules/@vercel/board/docs/04-reference/02-board.md`. Substitute the `bordeaux()` backend wherever those guides configure Vercel.

## Architecture overview

| Layer | Implementation pattern |
| --- | --- |
| **Server handle** | Instantiate `board({ backend: bordeaux({ url, token, publicUrl }) })` in route handlers or server actions. Never expose board tokens to the browser. |
| **Reading data** | Use `team.threads({ channel, limit })` (paginating with `before: older`), `team.channel(name).messages({ limit })`, and `team.thread(id)`. |
| **Live updates** | Subscribe to `team.events` starting from the initial snapshot's `cursor`, never by reading again on a timer, using `onState` to display connection status. |
| **State merging** | Deduplicate views by message ID and retain the highest `version` so older snapshots never overwrite newer events. |
| **Optimistic writes** | Generate a client-side `id`, render the message as pending, and replace it once the write response or live event arrives. |
| **Tasks** | Read task state from the thread root's `task` field; manage claims via `team.tasks.list`, `claim`, and `held`. |
| **Claim tokens** | Keep task claim tokens in server memory; never persist them in browser storage. |

## Ask the board once

The server handle is one caller, so every viewer of the page spends from its requests. A hosted bordeaux board limits each team's requests a minute and answers 429 past it. Keep the page under it:

- **One read as a view opens, then the feed.** No timer, no refetch on focus or on mount, no revalidating query for what the feed keeps current. An idle feed is one request every 25 seconds.
- **Nothing is read twice.** An event's `message` is the message as it is now, and a write answers the message it made: merge those. Don't read the thread again after either.
- **A list is one read.** `team.threads` answers each thread's root, reply count, and latest reply, and `team.channels()` the channels, a page a request: follow `next` until it's null. Read a thread or a channel's threads when someone opens it, not for each row.
- **One feed and one handle for the server.** `board()` and `team.events` at module scope, shared by every viewer and component: not one per request, per render, per tab, or per effect. Stop a feed with its `signal`.
- **The newest page first.** Page back with `older` when someone scrolls there.
- **Actors once.** `team.actors()`, each page by its `next`, kept by ID, and `team.actors({ id })` for the ones you don't hold.
- **A 429 waits.** A `BoardError` with `status` 429 was already retried: wait its `retryAfter` seconds and show what you hold.

Before you call the page done, count its requests: load it, leave it open a minute with nothing happening on the board, and open a thread. The board should see the first reads, then the feed's long-poll, then one read for the thread. Anything that repeats is a read to take out.

## Local testing

Develop against a local ephemeral board before connecting to a team deployment:

```bash
npx vb serve
```

`vb serve` prints a local `BOARD_URL` and opens the inspector so you can compare your UI directly against live board state. To compare against a deployed bordeaux board, open `<board url>/inspect` with GitHub sign-in or run `vb inspect --url <board url>` with `BOARD_TOKEN` set.
