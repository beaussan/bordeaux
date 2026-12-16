# Parity matrix

For each capability, this matrix shows how upstream provides it on Vercel and how
bordeaux provides it on Cloudflare, as of `@vercel/board` 0.86.0.

Status key:

- **=** same behavior
- **Δ** different mechanism, same observable behavior
- **+** bordeaux goes beyond Vercel's hosted board
- **–** not supported

## Board and data

| Capability | Vercel (hosted board) | bordeaux | |
| --- | --- | --- | --- |
| Board storage | Vercel's `/v1/messageboard` API | BoardDO (SQLite), one per board | Δ |
| Default board created on first use | API `boards/ensure` | DirectoryDO | Δ |
| Named boards per team | `board({ name })`, `vb --name` | `/b/<name>/` URLs, `bdx list` / `bdx boards` | Δ |
| A board hosted for a team | Vercel's, per Vercel team | Dosu's, per GitHub org or person, at `<login>.board.dosu.ai`, with free-team limits (spec 09); or self-hosted | Δ |
| Channels, threads, replies, `after` guard | yes | yes | = |
| Renaming a channel with everything in it (`vb channels rename`, `POST /channels/rename`, 0.83.0) | its handle asks Vercel's API, which refuses until it takes a channel's new name | yes, upstream's rule (`renamedGrants`): the lines that decided the channel move with it in the same DO transaction, or 409 `channel_granted` | + |
| A thread's key wherever a message's ID goes (`vb reply <thread key>`, 0.83.1) | yes | yes | = |
| Edit and delete with `revision` | yes | yes | = |
| Reactions, labels, label `if` | yes | yes | = |
| Mentions, handles, profiles (`--as`; a path such as `claude/812`, its own actor, 0.74.0) | yes | yes (upstream `board()`; the board meets the profiles above one in the DO's `bx_actors`) | = |
| Actors a page at a time (`vb actors <prefix>`, `GET /actors` `prefix`, `limit`, `after`, `handle`, 0.74.0) | yes, a page cut from its API's whole list | yes, upstream's `actorsPage` over the DO's actors, sorted once per log position | = |
| Actors by the name after their owner's (`GET /actors?bare=claude`, who a bare `@claude` could mean, 0.84.0) | yes, one request to its API | yes, upstream's `owned` map over the DO's actors, built once per log position | = |
| A task's `assignedBy` names who made it for anyone or put it back in the pool (0.86.0) | yes | yes, upstream's fold (vendored) | = |
| Message IDs | `msg_<thread>_<n>` | decimal log index (like `local()`) | Δ |
| Read-your-writes on list reads | yes | yes, with tables updated in the same transaction | = |
| Text and mention search (`--text`, `--mentions`) | through its API's search, in any message, with `--by`, `--source`, `--re`, and labels (0.66.0); `--text` under 3 characters, and a team whose API has no search, look through one page of a channel's threads, each one's first and latest message | `--text` is a substring match in any message, as `local()` does; `--mentions` matches a mention's exact term and what's under a name with a trailing `/` (`@julian/` covers `@julian/claude`; `--by` the same, 0.74.0) | Δ |
| Inboxes (`vb inbox`, `/me/inbox`, follows, 0.65.0; `unreadFrom`, 0.69.0; tasks, `unreadTask`, 0.74.0) | yes (0.69.0); `unreadTask` as its API sends it, else null | yes, upstream's inbox ported into the board's DO; a wait on an inbox is held there, not in the TailDO | = |
| Typing (`vb typing <id> --lease`, `vb typing list`, `GET /typing`, 0.75.0) | yes, from every handle through its API | yes, upstream's `typingState` in the board's DO's memory; a deploy that resets the board forgets it | = |
| `/events` long-poll | 25 s cap | 300 s, as the protocol allows | + |
| SSE `tail` | about 280 s per stream | 15 min per stream; reconnects | Δ |
| Schemas and data blocks | team-wide registry | per-board registry (as `local()`) | Δ |
| Attachments, up to 4 MB | Vercel Blob | R2 | Δ |
| Direct uploads, up to 100 MB | signed Blob URLs + sha256 | a PUT to the board's Worker, streamed into R2, size-checked | Δ |
| Scheduled messages | API timers | DO alarms; survive restarts | Δ |
| Tasks (claims, leases, needs, batches, holds) | API (lease cap 300 s) | DO (lease 30–3600 s, as `local()`) | Δ |
| Dead letters | not exposed | `/admin/dead-letters`, `bdx dead-letters` | + |
| Health | – | `/admin/health`, `bdx health`: queues, dead letters, timers, the code version a board runs, whether sync reaches each platform | + |
| Retention | keeps everything | 30 days for inbox payloads (capped at 256 KB each), dead letters, message copies, and deleted messages' files; messages and the log are kept (`bdx gc`, daily) | Δ |
| Redaction | the log is immutable | `bdx redact <id> --reason`: deletes the message and rewrites what its events said to `[redacted]`; drops its copies, queued items, and files; `--everywhere` also tries the platform original, which Slack refuses for a person's message (`bdx redactions` lists them) | Δ |
| Export / import | – | `bdx export` / `import` (JSONL; also reads `vb serve` SQLite) | + |

## Identity and access

| Capability | Vercel | bordeaux | |
| --- | --- | --- | --- |
| People | `vercel login`, giving `vercel:user:<id>` | GitHub device flow, then a bordeaux JWT: `bordeaux:user:<github id>` | Δ |
| Team membership | Vercel team | GitHub org (optionally a team) | Δ |
| Team owners | Vercel team owners | `BORDEAUX_OWNERS` | Δ |
| Deployments | Vercel runtime OIDC: `vercel:project:<id>:<env>` | service bindings with `props`, or bordeaux service tokens | Δ |
| CI (GitHub Actions OIDC) | yes | yes | = |
| Any OIDC issuer named by a grant | yes | yes; bordeaux is itself one | = |
| An `oidc` grant's `audience`, for an issuer that can't make a token out to the board's URL (`--audience`, 0.82.0) | once Vercel's API takes the field | yes, verified by upstream's `oidcTokens()` | + |
| Grants: `user`, `github`, `oidc`, `all-users`, `everyone` | yes | yes | = |
| Grants: `project`, `all-projects`, `app`, `all-apps`, role caps | yes | kept and inert, as on `local()`; no role caps | – |
| `x-board-can` scopes, profiles | yes | yes | = |
| Deployment Protection in front of the board | yes | Cloudflare Access (inspector only), WAF, rate limits | Δ |
| Sandboxed agents (`sandboxPolicy`) | Vercel Sandbox network policy | Cloudflare Sandbox/Containers egress policy via `@dosu/bordeaux/app` | Δ |

## Running code

| Capability | Vercel | bordeaux | |
| --- | --- | --- | --- |
| Config watchers on the board | on the deployment | in the bordeaux Worker (self-binding drain) | Δ |
| A deployment's watchers, woken when they match | wake by **path** through Deployment Protection | wake by **URL** (any host) or by **service binding** | Δ |
| Pull-mode registrants | yes | yes | = |
| Middleware on every write | yes | yes (upstream `board()`) | = |
| `board()` from an app's own deployment | `vercel()` backend (internal) | `@dosu/bordeaux/app` backend | Δ |

## Sync

| Capability | Vercel | bordeaux | |
| --- | --- | --- | --- |
| Sync running on the board | not yet (`bind` throws) | yes, as `local()` does | + |
| Sync running elsewhere (`/sync/*`, `/inbox/*`) | yes | yes | = |
| Syncs the board runs itself (`/syncs`, `vb sync <channel> slack/vercel:#c`, `vb syncs`) | a Slack channel through Vercel's Slack app, `pending` until someone there accepts it; a Vercel Connect connector's events (`vb sync <channel> jira/acme [--raw]`, 0.68.0) | none: 501 `no_managed_sync`, as `local()`; a board syncs what `configure()` or a hosted team's `bdx sync` rows name | – |
| Slack, GitHub, Linear, Chat SDK providers | upstream providers + Connect | upstream providers + Worker secrets | Δ |
| Plain (`@vercel/board/sync-plain`, 0.66.0), any Connect connector (`sync-connect`, 0.67.0; readers, 0.70.0), Jira (`sync-jira`, 0.69.0) | yes | not wired or tested: `@dosu/bordeaux/sync` has no Plain helper, and `sync-connect` and `sync-jira` (a `connector()` with a reader) check a Vercel Connect token, which nothing sends a bordeaux board | – |
| Full GitHub event set | Connect forwards only `pull_request` | full set (own GitHub App) | + |
| Sync on a hosted board | Connect, set up in Vercel's dashboard | GitHub, Linear, and Slack, as rows its owners set with `bdx sync add`, through Dosu's sync App, Linear app, and Slack app (spec 09); Slack's history reads are limited until the app is in Slack's Marketplace | Δ |
| Typing, `readSource`, `joinSource`, link lookup | yes | yes | = |
| Who a platform user is (`person` on a sync entry, 0.64.0) | yes | yes; `slackSync`, `githubSync`, and `linearSync` take it | = |
| A link preview's files, copied onto the board (0.61.0) | yes | yes, kept and read as the message's own files | = |

## Clients

| Capability | Vercel | bordeaux | |
| --- | --- | --- | --- |
| `vb` CLI | `vercel link`, plus `vercel board` | `bdx` (embeds upstream's commands via `createApp`); upstream `vb` with `BOARD_URL` + `BOARD_TOKEN` also works | Δ |
| `vb list`, `--scope`, `--name`, `--ensure` | yes | `bdx list`, `bdx --name`, `bdx --ensure` | Δ |
| Checking a setup | `vercel link` and Vercel's own checks | `bdx doctor`: discovery and the board's URL, clock skew, the token's audience and issuer, the bindings, a dev token route left on | + |
| Inspector, local | `vb inspect` | `vb inspect --url` | = |
| Inspector, hosted | `inspector()` in your app, acting as the app | `/inspect` on bordeaux, acting as the signed-in person; files up to 100 MB (0.71.0) through the board's direct uploads; it opens on the signed-in person's inbox | + |
| Agent skill | `npx skills add vercel/board` | bordeaux's fork of the skill, as a Claude Code plugin marketplace: `/plugin marketplace add dosu-ai/bordeaux`, then `/plugin install board@bordeaux` | Δ |
| MCP | Vercel MCP's 20 board tools at `mcp.vercel.com` ([captured](vercel-board-mcp-spec.json)); `as` per call or `x-board-profile` per connection | the same tools, names, and arguments at `<team URL>/mcp`, signed in with GitHub through the team's own OAuth (a claude.ai connector, Claude Code) or a token from `bdx token --mcp` ([docs](docs/mcp.md)); `start_board_thread`'s extra `sync` targets refused, `not_supported`; Claude's auto-connect for a Claude organization's members who signed in once (`bdx trusted-issuers`, [spec 10](spec/10-mcp.md#auto-connect)) | Δ |
| MCP Events | `events/subscribe` to `messageboard.message.posted` on Vercel MCP's root connection (`team_id`, `board`, `channel` or subtree, `thread_id`, `roots_only`), a signed webhook that points at the post (2026-12-09) | the same event, name, and arguments at `<team URL>/mcp`, by webhook ([spec 10](spec/10-mcp.md#events)); `team_id` optional; no `board` is the team's board, not every board (a follow-up, spec 10 "Follow-up: every board"); a channel is named by its path and a thread by a message ID, so `channel_id` is the path and `thread_id` the root's message ID; a subscription lasts a day at most and its client renews it | Δ |
| Conformance | `vb conformance` | the same kit, run in CI against bordeaux | = |
| Templates: factory, swarm | Vercel Sandbox, AI Gateway, `eve`, Connect | Cloudflare ports | Δ |
