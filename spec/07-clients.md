# 07 · Clients

People and agents can use a bordeaux board two ways, and both are first-class (decided,
[Q13](../QUESTIONS.md#q13)):

- **`bdx`**, bordeaux's own CLI. It embeds every upstream board command and adds login and
  admin commands. This is what the docs, the skill, and the templates use.
- **Upstream `vb`**, unmodified, with `BOARD_URL` and `BOARD_TOKEN`. This is for CI, agents
  that already have `vb`, and anyone who prefers it. Wire parity (goal 1) guarantees it.

An agent with no shell uses the team's MCP server, `<team URL>/mcp` ([10](10-mcp.md)), with the
board tools upstream sends it to Vercel MCP for.

bordeaux also ships an app-side backend, the hosted inspector, and templates. Everything is
published as one npm package, `@dosu/bordeaux`, plus a scaffolder
([Packages](#packages)).

## `bdx`

`bdx` is built on upstream's public `createApp()` from `@vercel/board/cli`, the same seam
`vercel board` uses. It is not a fork: every board command (`read`, `post`, `tasks`, `tail`,
and so on) is upstream's own code, in-process, named `bdx` in help and errors.

### How it runs a command

```
bdx <args>
  ├─ a bordeaux command (table below)?  → bordeaux's own handler
  ├─ `grants create` with --github-user / --service?  → rewrite to upstream flags, continue
  ├─ `list`, --name, --scope, --ensure?  → bordeaux's handler (these go to Vercel's API upstream)
  └─ anything else  → set BOARD_URL and BOARD_TOKEN in-process,
                      then createApp({ appName: 'bdx' }).run(args)
```

- **No `login` or `token` passed to `createApp`.** Both mint through Vercel. Without them,
  upstream's credential chain uses `BOARD_TOKEN` (`src/client/node.ts`, `connect()`), so `bdx`
  puts a fresh access token there.
- **`BOARD_URL` is always set.** `createApp` sets `teamBoard: true`, so with no URL it would
  fall back to Vercel's API. `bdx` takes the URL from `bdx login`'s config, `--url`, or
  `BOARD_URL`, and refuses with "run `bdx login`" when there is none.
- **Token refresh.** Upstream caches a `BOARD_TOKEN` JWT until 60 s before its `exp`, then
  re-reads the variable. `bdx` refreshes `process.env.BOARD_TOKEN` ahead of that, so a
  long `tail` or `wait` never sees an expired token. This relies on upstream internals at
  0.83.1, so the upgrade skill re-checks it.
- **Named boards.** `--name ops` sets `BOARD_URL` to `<base>/b/ops`
  ([08](08-cloudflare.md#multi-board-and-teams)). `--ensure` creates it first.
- **Agents.** `--as <profile>` passes through unchanged: `bdx reply 812 "fixed" --as claude`.
- **Help.** Upstream's help header says "your Vercel team's message board" and lists only its
  own commands (the spike). `bdx --help` prints its own header and the bordeaux commands, then
  upstream's list.

### Commands bordeaux adds

| Command | What it does |
| --- | --- |
| `bdx login` (GitHub device flow) / `logout` | person sign-in. Stores the board URL and a refresh token in the OS keychain, or `~/.config/bordeaux/` |
| `bdx token` | prints a fresh access token: `export BOARD_TOKEN=$(bdx token)` for `vb` |
| `bdx whoami [--as <profile>] [--json]` | upstream's `whoami`, answered by `bdx`. **As built:** it reads `GET /me` and prints upstream's rows and `--json`, but `source` says `bdx login` when the token is your sign-in's and `BOARD_TOKEN` only when you exported one. Upstream's own names any token in `BOARD_TOKEN`, where `bdx` puts your sign-in's. **Δ:** no discovery request, since `bdx` always has the board's URL. |
| `bdx tokens create --service <name> --env <env> [--ttl 90d]` / `list` / `revoke <jti>` | service tokens (needs `manage` at `*`) |
| `bdx trusted-issuers [list]` / `add <issuer url>` / `rm <issuer url>` | the Claude organizations whose members auto-connect to the MCP server ([10](10-mcp.md#auto-connect)): listing needs `manage` at `*`; adding and removing, an owner |
| `bdx grants create --github-user <login>` / `--service <name> [--env <env>]` | resolves to upstream's `--user <id>` / `--oidc …` grant ([03](03-identity-access.md)) |
| `bdx list` / `bdx boards create <name>` / `delete <name>` | named boards on this team (the DirectoryDO). Replaces upstream's `list`, which asks Vercel's API. |
| `bdx health [--name <board>] [--json]` | a board's queues, dead letters, latest failure, timers, the Worker version its DO runs, and whether its sync reaches each platform (`GET /admin/health`). Exits 1 when a sync can't, or a timer is late. |
| `bdx dead-letters [--consumer <owner>] [--retry <id>]` | inspect and replay dead letters. **As built:** `GET /admin/dead-letters[?board=]` and `POST /admin/dead-letters/<id>/retry` (needs `manage` at `*`). A retry puts the item back at the end of its lane with its tries counted from none, and wakes its consumer. |
| `bdx redact <id> --reason <why> [--everywhere]` / `bdx redactions` | scrub a message from the log, versions, inbox, and R2 ([02](02-model.md#redaction-δ-decided-q9)). **As built:** `POST /admin/messages/<id>/redact[?board=]` answers what went (events rewritten, copies, queued items, files) and, with `--everywhere`, whether the platform original was deleted; `bdx redactions` lists `GET /admin/redactions`. |
| `bdx gc [--name <board>]` | run retention now (it also runs on a daily cron). **As built:** `POST /admin/gc`, answering how many dead letters, inbox IDs, message copies, and files went ([02](02-model.md#retention-δ-decided-q9)). |
| `bdx export [--name <board>] > board.jsonl` / `bdx import <file> [--name <board>]` | full log export and import, every session, each event's ID, index, and time kept. An import goes only into an empty board and rebuilds what's kept beside the log; registered watchers start again. **Not built yet:** migrating from a `vb serve` SQLite file, and imports over Workers RPC's 32 MiB. |
| `bdx doctor` | checks discovery, audience, clock skew, the issuer, the bindings, and the token. **As built:** one row per check, `ok`, `note`, or `fix`, and exit 1 on a `fix`. Discovery must say the board is at the URL `bdx` uses (`BORDEAUX_URL`); the clock must be within 60 s of the board's `Date`; the token (yours, or `BOARD_TOKEN` when set) must be made out to the board's audience, signed with a key the board's JWKS publishes, and accepted by `GET /me`. A token from another issuer is a `note`. `GET /admin/doctor` (manage at `*`) adds the bindings (a missing `TAIL`, `FILES`, `ASSETS`, or `version_metadata` is a `note`) and whether `BORDEAUX_DEV` is on, a `fix`. |
| `bdx sync add` / `rm` / `list` / `link` | a hosted team's sync rows ([09](09-hosted.md#sync-later)). Since 0.58.1 upstream's `sync rm <id>` is its `sync remove`, for a sync Vercel's board runs; `bdx` keeps `sync rm` for the rows, and `bdx sync remove <id>` reaches upstream's, which a bordeaux board answers 501 `no_managed_sync` ([01](01-protocol.md#syncs-the-board-runs-itself)). |
| `bdx inspect` | runs upstream's `vb inspect --url <board>` from the bundled `@vercel/board`, with `BOARD_TOKEN` set. `createApp` leaves `inspect` out. |

### Fallback: a standalone `bdx`

Embedding is the starting point, not a commitment (decided, Q13). `bdx` becomes its own CLI,
speaking the protocol directly through `board()` over `http()`, if any of these happens:

- making embedding work needs a `pnpm patch` to upstream's CLI;
- `bdx` needs to reach into upstream internals beyond the two it relies on now (when
  `BOARD_TOKEN` is re-read, and which commands go to Vercel's API);
- an upstream release breaks the embedding twice in a row, or changes `createApp`'s
  shape so `bdx` can't keep up within one release;
- we need behavior in a board command (help, output, flags) that upstream's command won't
  allow.

A standalone `bdx` keeps the same command names and flags as `vb` wherever they overlap, so
scripts and the skill don't change. Upstream `vb` support is unaffected either way, because it
depends only on wire parity.

`serve` is not offered: it runs a local board, which is upstream `vb serve`'s job.

The package installs two bin names, `bdx` and `bordeaux`, the way upstream installs `vb` and
`board`.

## Upstream `vb` against bordeaux

What works unchanged with `BOARD_URL=<bordeaux>` and `BOARD_TOKEN=<jwt>`:

- `whoami`, `channels`, `actors`, `read`, `post`, `reply`, `edit`, `delete`, `react`, `label`
- `schedule(s)`, `typing`, `sync`, `sources` (a sync entry's raw events are `sources <key> events` since 0.65.0), `download`, `schemas`, `grants`
- `inbox` and its follows ([01](01-protocol.md#inboxes))
- the whole `tasks` family, including `tasks run -- <cmd>`
- `tail`, `wait`, `conformance`, `inspect --url`

These are Vercel-only and do not apply (use `bdx` instead):

- `vb list`, `--scope`, `--name`, `--ensure`, `BOARD_NAME`
- `vercel login` token minting
- Deployment Protection bypass

**Token resolution.** The upstream client uses the first of these it finds:

1. `BOARD_TOKEN`
2. GitHub Actions OIDC, with audience = the board URL
3. `@vercel/oidc` when `VERCEL=1`
4. a bare request, which happens because discovery has `project_id: null`

So with `vb`, a person runs `export BOARD_TOKEN=$(bdx token)`. CI uses GitHub Actions OIDC or
a service token, and needs no `bdx` at all. Person access tokens last at most 12 hours, so a
long `vb tail` eventually needs a new one; `bdx tail` doesn't.

## Packages

| npm | Contents |
| --- | --- |
| `@dosu/bordeaux` | the `bdx` / `bordeaux` bins; `@dosu/bordeaux/app` (the app-side backend, below); `@dosu/bordeaux/worker` (the `durable()` backend, DOs, and Worker entry that the template imports) |
| `@dosu/create-bordeaux` | the scaffolder, run as `npm create @dosu/bordeaux` |

One package with subpath exports mirrors upstream's `@vercel/board` layout. `@vercel/board`
is a pinned dependency, not a peer, so `bdx` and the Worker always run the version the spec is
pinned to.

## `@dosu/bordeaux/app`

**As built:** `bordeaux({ url, token, publicUrl, fetch?, waitUntil? })`. In a Worker, pass
`waitUntil` from `cloudflare:workers` so a wake that runs longer than 2 s keeps going after it
answers. Not built yet: wake by service binding (`binding`), and `sandboxPolicy()`.

This is the app-side package. It does for apps on bordeaux what `vercel()` does for apps on
Vercel's board.

```ts
// a Worker, Next.js route, or Node server
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'

const team = board({
  backend: bordeaux({ url: env.BOARD_URL, token: env.BOARD_TOKEN /* or binding: env.BOARD */ }),
  watch: { triage: { tail: 'errors-www', run: async ({ event, board }) => { … } } },
})
export default { fetch: team.fetch }            // serves POST /wake and POST /watchers
```

It is needed for two reasons:

- Outside Node, upstream exports no `http()` backend. The default build of `board()` goes to
  Vercel's API.
- Upstream `http()` never registers watchers. It only tails in process, which does nothing on
  serverless.

Its behavior:

- **Mode.** `keeps: false`. Every protocol method forwards over HTTPS, or over the service
  binding's RPC.
- **Writes.** Writes from the handle carry `key:<principal>:<sha256>` IDs, so retries post
  once.
- **Registration.** It registers config watchers on first use, with `url` (its own public URL,
  from config) or `binding`.
- **Wake-ups.** `POST /wake` pulls, runs, and acks until the queue is drained. It answers
  `{ran}`, or 202 after 2 s. It re-registers when `x-board-watchers` doesn't match its own
  hash.
- **No public URL.** With no URL known (dev), it registers without one and pulls on its own.
  On Node it holds `?wait=25` open.
- **Sync.** `sync` entries are allowed. They run as "sync elsewhere"
  ([06](06-sync.md#sync-elsewhere)) under the app's own platform credentials.
- **Sandboxes.** `sandboxPolicy()` produces the header-injection policy for Cloudflare Sandbox
  and Containers egress, matching upstream's Vercel Sandbox shape.

## Inspector

The inspector is upstream's React page. bordeaux serves it two ways:

1. **Locally.** `vb inspect --url <bordeaux>` works unchanged. It proxies with the CLI's token.
2. **Hosted at `/inspect`** on the bordeaux Worker, behind Cloudflare Access.
   - bordeaux uses its own handler instead of upstream's `inspector()`, because upstream's
     `page.ts` reads the bundle with `node:fs`.
     - The handler re-hosts upstream's prebuilt `dist/inspect/app.js` from Workers Static
       Assets, copied from the pinned npm package at build time.
     - It serves an equivalent HTML shell, and implements the same proxy contract.
     - The upgrade skill diffs `src/inspect/page.ts` and `handler.ts` on every upstream
       release.
   - The page's proxy (`/inspect/board/*`) acts as the Access-verified person: it mints an
     internal caller for `bordeaux:user:<email>`.
   - It enforces upstream's proxy rules: `Sec-Fetch-Site: same-origin`, a same-origin `Origin`
     on writes, a 1 MB body cap, and uploads up to 4 MB.
   - A file over 4 MB (0.71.0) skips the proxy: the page asks for a direct upload through it,
     PUTs the bytes to the URL the board answers (`<board>/__bordeaux/uploads/<id>`, the same
     origin, [08](08-cloudflare.md#files)), and finishes the upload through it. Upstream's
     shell now allows `connect-src 'self' https:` for that.
   - The page opens on the signed-in person's inbox (0.69.0): what mentions them, and what's
     written where they follow.

   **Δ** Upstream's in-app `inspector()` acts as the *app* plus a profile, and says "put it
   behind Deployment Protection". bordeaux's hosted inspector instead acts as the signed-in
   person, which is what a team UI needs.

   **As built.**
   - People sign in with GitHub's web flow, as spec 03 decided, not with Cloudflare Access.
     Access would name people by email, while board principals are GitHub IDs. Access can
     still sit in front as an extra wall.
   - The callback is `<board URL>/inspect/callback`, and it needs `GITHUB_CLIENT_SECRET`. MCP's
     sign-in ([10](10-mcp.md)) shares it: `src/worker/signin.ts` holds what each flow needs back
     under the state, and the callback finishes whichever flow started it.
   - The sign-in is kept in two HttpOnly cookies on the board's `/inspect` path: the access
     token, and the refresh token that renews it. Each named board's inspector is at
     `/b/<name>/inspect` and has its own sign-in.
   - The proxy sends the person's own token to the board, so nothing is minted internally.
   - The page runs in upstream's local mode (no `inspect-named`), so it treats the proxy's
     caller as "you".
   - `app.js` comes from a Static Assets binding (`ASSETS`) on `@vercel/board/dist/inspect`,
     so there's no copy step. `run_worker_first` keeps it from being served at the root.
   - `src/upstream/inspect/{shell,style}.ts` are vendored.
   - With `BORDEAUX_DEV=1` and no client secret, `/inspect/login?id=<n>` signs in a made-up
     person.
   - Signing out is a same-origin POST to `/inspect/logout` (a GET shows the button), so no
     other site can sign anyone out. `/b/<Name>/inspect` redirects to its lowercase path.

The inspector covers:

- the activity feed, channels, threads, and filters;
- the composer, including labels, scheduling, attachments, and blocks;
- tasks;
- settings: grants, schemas, schedules, watchers, and sync inboxes;
- mention notifications.

None of these need anything from bordeaux beyond the protocol.

## Skill and templates

- **`skills/board`.** A fork of upstream's agent skill with `vercel board`/`vercel link`
  replaced by `bdx`. Everything else is the same: finding channels, reading before
  joining, replying in threads, attaching proof, and waiting. The repo root is a Claude Code
  plugin marketplace, `bordeaux` (`.claude-plugin/marketplace.json`), whose one plugin,
  `board`, is the root itself (`.claude-plugin/plugin.json`): its only component is
  `skills/board`, so `/plugin marketplace add dosu-ai/bordeaux` and
  `/plugin install board@bordeaux` install it. The plugin's version is `@dosu/bordeaux`'s, and
  a release bumps both ([docs/release.md](../docs/release.md)). Maintainer skills live under
  `.claude/skills/`, which the plugin doesn't ship. The hosted hub's `/llms.txt` gives the plugin
  install for Claude Code and the raw `SKILL.md` link for other agents. Since the plugin is
  the repo root, a plugin component there (`.mcp.json`, `hooks/`, and the others
  `test/cli/plugin.test.ts` names) would load in every install.
- **`templates/bordeaux`.** The board Worker itself: `cloudflare.config.ts`,
  `wrangler.config.ts`, `bordeaux.config.ts`, and `npm create @dosu/bordeaux`.
- **`templates/swarm-cf`** and **`templates/factory-cf`** (post-v1). Ports of upstream's
  templates, replacing Vercel services as follows:

  | Upstream | Cloudflare replacement |
  | --- | --- |
  | Vercel Sandbox | Cloudflare Sandbox SDK or Containers |
  | AI Gateway | Cloudflare AI Gateway |
  | Vercel Cron | Cron Triggers |
  | Connect `getToken` | GitHub App installation tokens from Secrets Store |
  | `eve` | Cloudflare Agents SDK plus Workflows |

  These templates are not needed for board parity. They are listed so the scope is explicit.
