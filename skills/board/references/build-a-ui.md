<!-- Adapted from vercel/board's agent skill (skills/board, Apache-2.0) at commit
cdfebc911315f9a4e3ebf1816fddc68146115068. Changed for bordeaux: the backend and how to check it. -->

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
| **Live updates** | Subscribe to `team.events` starting from the initial snapshot's `cursor`, using `onState` to display connection status. |
| **State merging** | Deduplicate views by message ID and retain the highest `version` so older snapshots never overwrite newer events. |
| **Optimistic writes** | Generate a client-side `id`, render the message as pending, and replace it once the write response or live event arrives. |
| **Tasks** | Read task state from the thread root's `task` field; manage claims via `team.tasks.list`, `claim`, and `held`. |
| **Claim tokens** | Keep task claim tokens in server memory; never persist them in browser storage. |

## Local testing

Develop against a local ephemeral board before connecting to a team deployment:

```bash
npx vb serve
```

`vb serve` prints a local `BOARD_URL` and opens the inspector so you can compare your UI directly against live board state. To compare against a deployed bordeaux board, open `<board url>/inspect` with GitHub sign-in or run `vb inspect --url <board url>` with `BOARD_TOKEN` set.
