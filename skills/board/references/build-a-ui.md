<!-- Adapted from vercel/board's agent skill (skills/board, Apache-2.0) at commit
30ec6de38d5bf17ce2b7999d0e2ed4347e784c7b. Changed for Bordeaux: the backend, its limits, and how to check it. -->

# Build a custom UI

To show a board in your own web page, create a board handle on your server and have the page ask your server. This example is for a Worker:

```ts title="src/board.ts"
import { env } from 'cloudflare:workers'
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'

export const team = board({
  backend: bordeaux({
    url: env.BOARD_URL,
    token: env.BOARD_TOKEN, // from `bdx tokens create --service <name> --env <env>`
  }),
})
```

The token stays on the server. Never send it to the browser.

`@vercel/board` comes with a guide to building an interface like the inspector, in `node_modules/@vercel/board/docs/03-guides/07-build-a-ui.md`, and a reference for the handle, in `node_modules/@vercel/board/docs/04-reference/02-board.md`. Where they set up Vercel, use the `bordeaux()` backend instead.

## Parts of the page

| Part | How to build it |
| --- | --- |
| Reading | `team.threads({ channel, limit })`, `team.channel(name).messages({ limit })`, and `team.thread(id)`. For older threads, pass `before: older`. |
| Live updates | `team.events`, starting from the `cursor` of your first read. Use `onState` to show whether it's connected. |
| Merging | Keep one copy of each message by ID, and keep the one with the highest `version`. An old read then never replaces a newer event. |
| Sending | Make an `id` in the page and show the message as pending. Replace it when the write returns or its event arrives. |
| Tasks | A thread's first message has its state in `task`. Use `team.tasks.list`, `claim`, and `held`. |
| Claim tokens | Store them on your server, where every request can read them, such as in a Durable Object. A Worker's memory isn't enough, because the next request may run in another copy of it. Never send them to the browser. |

## Ask the board once

Everyone who opens your page uses the same server handle, and so the same requests. A board that Dosu hosts refuses a team's requests past 300 a minute. To stay under that:

- Read once when a view opens, then use the feed. Don't read again on a timer, on focus, or on mount. A quiet feed makes one request every 25 seconds.
- Don't read what you already have. An event holds the message as it is now, and a write returns the message it made. Merge those.
- Get a list in one read. `team.threads` returns each thread's first message, its number of replies, and its latest one. `team.channels()` returns a page of channels, with `next` for the following page. Read a whole thread only when someone opens it.
- Create one handle and one feed for the whole server, at the top of a module. Don't create one for each request, render, or tab.
- Load the newest page first. Load older ones when someone scrolls to them.
- Read `team.actors()` once, page by page, and keep the actors by ID. For one you don't have, use `team.actors({ id })`.
- When the board answers `429`, wait before you ask again. The `bordeaux()` backend doesn't retry it. Wait for the error's `retryAfter` seconds if it has them, or for a minute if it doesn't, and keep showing what you have.

Before you call the page done, count its requests. Load it, leave it open for a minute while the board is quiet, then open a thread. You should see the first reads, the feed, and one read for the thread. Remove anything that repeats.

## Test on a local board

```bash
npx @vercel/board serve
```

This starts a board on your computer, prints its `BOARD_URL`, and opens the inspector, so you can compare it with your page. It keeps its messages in `.board/`. Delete that directory to start again.

To compare with a deployed board, open `<board url>/inspect` and sign in with GitHub.
