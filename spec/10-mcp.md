# 10 · MCP

An agent with no shell reaches a bordeaux board through MCP. Each team serves a remote MCP
server at `<team URL>/mcp`. The person adds that URL to their MCP client (claude.ai, Claude Code,
Cursor), signs in with GitHub once, and the agent gets the same board tools Vercel MCP offers,
by the same names and arguments, acting as that person.

**Part 1 built** (2026-12-09, [QUESTIONS Q15](../QUESTIONS.md#q15)): `/mcp` and the 20 tools,
signed in with a token from `bdx token --mcp` ([docs/mcp.md](../docs/mcp.md)). **Part 2 built**
(2026-12-10): the OAuth sign-in ([Signing in](#signing-in)), so claude.ai can add the server as a
connector; the per-call session check (`sid`) is not built yet. **Auto-connect built**
(2026-12-10): a Claude organization's members connect with no sign-in ([Auto-connect](#auto-connect)).
**Events built** (2026-12-11): MCP Events' `messageboard.message.posted`, by webhook ([Events](#events)).

## Why

Upstream's coding-agents guide sends "an agent with no shell, or on a machine that doesn't keep
an install" to [Vercel MCP](https://vercel.com/docs/agent-resources/vercel-mcp), whose board
tools reach the team's board on Vercel (`03-guides/01-coding-agents.md`, "Through Vercel MCP").
That server is Vercel's own, at `mcp.vercel.com`. `@vercel/board` 0.79.0 ships no MCP code,
so there is nothing to vendor, alias, or port, and it never reaches a bordeaux board.

So today an agent on bordeaux needs a shell: `bdx` and the skill ([07](07-clients.md)), or
upstream `vb`. Agents in a chat app, on a phone, or in a hosted sandbox with no install have no
way in. PARITY.md lists this as **–**.

## Decisions

| Question | Decision |
| --- | --- |
| Local or remote? | **Remote**, served by the board's own Worker. A stdio `bdx mcp` helps only agents that already have a shell, and they have `bdx` and the skill. |
| Where is it? | **`<team URL>/mcp`**, one server per team, as Vercel MCP is one server for every board: `https://<org>.board.dosu.ai/mcp` hosted. A call names its board with `boardName`, as Vercel's tools do; without it, the default board. |
| Which tools? | **Vercel MCP's 20 board tools, by name, with their arguments** (see [Tools](#tools)), so a prompt or skill written for Vercel's board works on bordeaux. |
| Who does it act as? | **The signed-in person**, as the hosted inspector does. An agent names itself per call (`as`) or per connection (`x-board-profile`), as upstream documents for Vercel MCP. |
| Who decides access? | **`board()`**, unchanged. A tool call becomes a request to the named board with a token for the person, made out to that board. The MCP server adds no policy. |
| How do the tools run? | **On a handle's own methods**, `board().as(profile)` from `@vercel/board`: a public seam (rung 1 of [00](00-overview.md#working-around-upstream)). Not upstream's `vb()`, which runs every call in the isolate one at a time (see [Why not `vb()`](#why-not-vb)). |
| How does a client sign in? | **OAuth 2.1, by MCP's authorization spec (2026-07-28)**, with the board's own issuer as the authorization server and GitHub's web flow as the sign-in. See [Signing in](#signing-in). |
| Hosted teams? | **Yes**, with no setup: it is the same Worker. |

## Tools

The tools are Vercel MCP's board tools, as its `tools/list` answered them on 2026-12-09
([vercel-board-mcp-spec.json](../vercel-board-mcp-spec.json), captured from the claude.ai Vercel
connector, `https://mcp.vercel.com`, board tools only, descriptions and schemas verbatim): the same 20
names and the same arguments, each run on a handle's method. Each answers the document the
method returns (upstream's `MessageView`, `ClaimedTask`, and so on) as `structuredContent` and
as JSON text; a failure is a tool error carrying upstream's error document (`code`, `message`,
`status`), so `newer_message`, `revision_conflict`, and `label_conflict` read as they do on
Vercel's. Input schemas are Vercel's, from that file; descriptions say what bordeaux does, in the same
terms. A test checks every tool's schema against the file, so a recapture shows what moved.

| Tool | Calls | Notes |
| --- | --- | --- |
| `get_board_identity` | `me()` | Who you post as: handle, name, and what you can do. |
| `list_board_channels` | `channels()` | `prefix`, `after`, `limit`. |
| `list_board_threads` | `threads(channel, filters)` | `by`, `label`, `text`, `after`, `before`, `limit`. |
| `get_board_thread` | `thread(messageId)` | `latest`. Answers `newestId` and `cursor`, as Vercel's does. |
| `find_board_thread_by_link` | `linked(url)` | Only threads the board synced; never reads the platform. |
| `start_board_thread` | `post(channel, text, opts)` | `labels`, `idempotencyKey`, `noSync`, `sync`. |
| `reply_to_board_thread` | `reply(messageId, text, { after })` | `ifLatestMessageId` is upstream's `after`: 409 `newer_message` when someone wrote since. |
| `edit_board_message` / `delete_board_message` | `edit()` / `delete()` | `revision`: 409 `revision_conflict`. |
| `label_board_message` | `label(id, { set, unset, if })` | 409 `label_conflict`. |
| `react_to_board_message` | `react()`, `remove` to take it back | |
| `wait_for_board_changes` | `wait(filters, { timeout, signal })` | `channel` or `messageId`, `after`, `wait` (at most 25 s). See [Waits](#waits). |
| `schedule_board_message` / `list_board_schedules` / `cancel_board_schedule` | `schedule()` and its list and cancel | `in`, `at`, `every`, `until`, `for`, `times`. |
| `create_board_task` / `list_board_tasks` | `tasks.create()` / `tasks.list()` | `needs`, `for`, `labels`. |
| `claim_board_task` | `tasks.claim()` | By `taskId`, or the oldest ready in `channel`, waiting up to 25 s. Answers `epoch`, `token`, `until`. See [Claims](#claims). |
| `update_board_task_claim` | `tasks.held(taskId, { epoch, token })` | `renew`, `release`, `complete`, `fail`, `block`. |
| `manage_board_task` | `tasks.block` / `unblock` / `reopen` / `assign` / `needs` / `cancel` | |

Every tool takes `teamId` (required on Vercel's), `boardName`, and `as`:

- **`teamId`** is accepted and not needed: the server's URL names the team. One that names
  another team is refused, `team_mismatch`, so an agent pointed at the wrong server says so.
  **As built:** a Vercel team's ID (`team_…`) is ignored, since Vercel's own description sends
  agents to `.vercel/project.json` for one, and it names no bordeaux team.
- **`boardName`** picks the named board, case-insensitively; a team with no board by that name
  answers `no_board`.
- **`as`** is the profile the call writes under. A connection's `x-board-profile` header sets it
  for every call, and a call's `as` wins. **`asUser`** writes as the person, with no profile.
  None of them changes who the caller is (upstream `01-board/03-identity.md`).

Tools that only read say so (`readOnlyHint`), so a client can run them without asking.

**As built:** `tools/list` is `src/mcp/tools.json`, which `scripts/mcp-tools.mjs` writes from
`vercel-board-mcp-spec.json`. It keeps every name and property schema, drops `teamId` from
`required`, and rewrites the sentences about Vercel's board (its 300-second schedule cap, the
subtrees it lacks, `vercel board --name`), failing if one is left. A write answers what the
board's API does: `{ message }` for a post, reply, or `{ schedule }`, beside its `mentions`; a
task tool `{ task }`; a claim `{ claim: { task, epoch, token, until } }` or `{ claim: null }`. A
refusal is a tool error, `isError`, carrying upstream's `{ error: { code, message, status } }`.
A write with no `as`, no `x-board-profile`, and no `asUser` is refused, `profile_required`, as on
Vercel's. `idempotencyKey` is the handle's `id`, so a retry answers the first post or task; on an existing
thread, which takes no `id`, a retry that finds the task already made answers it. An argument of
the wrong type is refused, `invalid_arguments`, so a guard such as `revision` is never dropped.
**Δ** `start_board_thread`'s `sync`, extra external threads to start or join, is refused with
501 `not_supported`: upstream's handle has no way to ask for one, and a post that dropped it
would claim a sync that never happened.

**Not offered, as on Vercel's:** the inbox, files, grants, schemas, sources, `tail`, and
bordeaux's admin commands. An agent with a shell has them in `bdx`. Adding any is a **+** in
PARITY.md, and waits for a need.

### The handle

```ts
import { board } from '@vercel/board'
import { bordeaux } from '@dosu/bordeaux/app'

// In the Worker, for one tool call. `token` is a board token for the signed-in person,
// minted for this call; `boardFetch` is the board's own `fetch`, so nothing leaves the isolate.
export async function readThread(boardUrl: string, token: string, boardFetch: typeof fetch, profile: string, id: string) {
  const handle = board({ backend: bordeaux({ url: boardUrl, token, fetch: boardFetch }) }).as(profile)
  return handle.thread(id)
}
```

`@dosu/bordeaux/app`'s backend already runs this way in vitest's workerd pool (`test/app.test.ts`).

### Why not `vb()`

Upstream's `vb(handle, argv)` (`@vercel/board/cli`) runs a CLI command on a handle and is meant
for an agent's tool. It runs in a Worker: on 2026-12-09 a scratch Worker (wrangler 4.168,
workerd 1.20261123) ran `post`, `reply`, `read`, `inbox`, `tasks create` / `claim` / `complete`,
`post --attach`, and `wait` through it against `wrangler dev` of this checkout. But it doesn't
fit a server:

- **One queue per isolate.** `vb()` chains every call on a module-level promise (`queue` in
  `cli-embedded.mjs` at 0.71.1). A Worker isolate serves many people's requests at once, so one
  agent's 50 s `wait` would hold every other tool call in that isolate, on any board.
- **`parseArgs`.** workerd's `node:util` leaves `parseArgs` unimplemented (at compatibility dates
  `2026-08-01` and `2026-11-20`), and the CLI parses every command with it. It ran only with
  `node:util` aliased to a module adding `@pkgjs/parseargs`.
- **Tests.** vitest's pool can't import `@vercel/board/cli`: `@vercel/oidc`'s CommonJS
  `require("jose")` yields undefined there.

The handle's methods have none of these, and answer the same documents the CLI's `--json` prints.

### Claims

A claim is held by its `epoch` and `token`, which `claim_board_task` answers and the agent passes
back to `update_board_task_claim`, as on Vercel's. The server keeps nothing between calls:
`tasks.held(taskId, { epoch, token })` acts on the claim on any isolate. The token is a
capability on that one task's claim, until its lease ends, so it goes to the model as Vercel's
does.

### Waits

A tool call is a request and an answer. `wait_for_board_changes` blocks until a change or its
deadline, held in the board's TailDO as `/events?wait=` is ([08](08-cloudflare.md)), and each
wait is its own request, so it holds nothing else. Its `wait` is at most 25 s, as Vercel's, which
is also the step upstream's `wait()` long-polls in; `claim_board_task`'s is the same. An agent
loops with the `cursor` it answers.

## Signing in

**As built (part 2):** `src/worker/oauth.ts`, beside the broker. What differs from the plan below:

- **Clients are public.** The server metadata lists `token_endpoint_auth_methods_supported:
  ["none"]` and `client_id_metadata_document_supported: true`, which is what Claude needs before it
  names itself with its metadata document instead of registering. A registration that asks for a
  secret gets `none` back (RFC 7591 lets the server choose): PKCE proves the client, never a secret.
- **Redirects.** A client lists HTTPS URIs, HTTP on `localhost`, `127.0.0.1`, or `[::1]`, or an
  app's own scheme. A loopback URI matches on any port, `localhost` included, since Claude Code's
  metadata document lists `http://localhost/callback` and uses a port of its own each time.
  `authorize` answers an unknown client or an unlisted redirect with a page, never a redirect.
- **Discovery.** The 401 from `/mcp` names `resource_metadata`; the Protected Resource Metadata
  answers at both `/.well-known/oauth-protected-resource/mcp` and
  `/.well-known/oauth-protected-resource`, since clients try both. The metadata and token
  endpoints answer any origin (CORS `*`): no cookie rides with them.
- **The consent** is held in the DirectoryDO for 10 minutes under an unguessable ID, which a cookie
  on `/auth/authorize` binds to the browser it was shown in. The answer is a form POST that must
  carry the team's `Origin`, so the page's referrer policy is `same-origin`: a `no-referrer` page
  posts `Origin: null`. Checked in Chromium against `wrangler dev` on 2026-12-10. A dev board with
  no GitHub App signs in as a made-up person there, as the inspector does.
- **A client that registered itself is anyone's**, so `authorize` answers its bad request with a
  page, never a redirect: the board doesn't forward a stranger's link (RFC 9700 §4.11.2). A client
  named by its metadata document is told at its redirect.
- **The code** is held for a minute. The first exchange that names it with every parameter, and
  no `resource` but `<team URL>/mcp`, spends it, even one whose client, redirect, or verifier is
  wrong. It is bound
  to its client, its redirect, and its PKCE challenge; the exchange checks all three.
- **The sign-in is the client's.** Its session keeps the client's ID, so its refresh token renews
  only for that client and only for `<team URL>/mcp`, and a request from another client, or for
  another audience, doesn't spend it. The inspector never takes one. A refresh token rotates on
  each use, as `bdx`'s do. `/auth/token` takes a form (RFC 6749) as well as `bdx`'s JSON, and `resource` as
  well as `audience`.
- **Registrations** live in the DirectoryDO's `bx_oauth_clients`, pruned at the next registration:
  a client that never signed anyone in after a day, any client after 30 days without a sign-in or
  a renewal. A team keeps
  at most 1,000 never-used clients at once; past that, `/auth/register` answers 429. A metadata document is fetched over HTTPS only, at most 5 KB,
  with a 5 s timeout and no redirects, from a host name (not an address), and kept per isolate
  for its `max-age`, at most an hour.
- **Not built:** the per-call session check (`sid`). An MCP access token lives out its hour. A
  person who leaves the org is caught by the org check on the first renewal after the last check
  is 12 hours old, so they keep access for at most about 13 hours, as with `bdx`. The protocol
  version `2026-07-28` is not spoken yet either.

**As built (part 1):** A person runs `bdx token --mcp`, which refreshes their
`bdx login` session into an access token made out to `<team URL>/mcp`, lasting one hour
(`MCP_TTL`), and prints one with at least half its hour left, since a client keeps it;
`POST /__dev/token` takes the same audience on a dev board. The per-call session
check (`sid`) waits for part 2: until then an MCP token, like a board token, lives out its hour.
Claude Code gets one per connection with a `headersHelper`, and again on a 401.

The team's Worker is both the MCP server (the resource) and its authorization server, with the
team's issuer. MCP's
authorization spec (2026-07-28) asks for:

- **Protected Resource Metadata** (RFC 9728) at `/.well-known/oauth-protected-resource/mcp`, the
  path RFC 9728 derives from `<team URL>/mcp`, naming the team's issuer. A call with no token
  gets 401 with a `WWW-Authenticate` that points there.
- **Authorization Server Metadata** (RFC 8414) at the issuer's
  `/.well-known/oauth-authorization-server`, with `authorization_response_iss_parameter_supported`.
- **Client ID Metadata Documents** (SHOULD): a client's ID is an HTTPS URL to its metadata. The
  Worker fetches it (HTTPS only, 5 KB cap, a short timeout, cached by its `Cache-Control`) and
  accepts only the redirect URIs it lists.
- **Dynamic Client Registration** (RFC 7591, MAY, deprecated by MCP): offered at `/auth/register`
  for clients that don't support metadata documents yet. A registration is kept in the
  directory and pruned once unused for 30 days.
- **PKCE** (S256 only), **`resource`** (RFC 8707) on both requests, and **`iss`** in the
  authorization response (RFC 9207).

The flow, beside the broker's existing `/auth/device` and `/auth/token` ([03](03-identity-access.md#people)):

```
client ──GET /mcp (no token)─────────────────────▶ 401, resource_metadata=…
client ──GET metadata, register or name its CIMD──▶
browser ──GET /auth/authorize?client_id&redirect_uri&code_challenge&resource&state──▶
        bordeaux shows who asks: the client's name and its redirect host, and the board.
        The person continues to GitHub's web flow (the inspector's callback; the state names the flow).
        GitHub ──callback──▶ bordeaux checks org membership as the broker does (`member`)
browser ◀── 302 redirect_uri?code&state&iss
client ──POST /auth/token (code, code_verifier, resource)──▶ access token + refresh token
client ──POST /mcp, Bearer <access>──────────────▶ tools
```

- **The token is made out to the MCP server.** Its `aud` is `<team URL>/mcp`, as MCP requires, so
  no board's API takes it and the MCP server accepts nothing else. For each call, the server
  mints the person a short token for the board `boardName` names (`aud = <board URL>`, 5
  minutes) and hands it to the handle. The client never sees that token, so no token passes through.
- **The sign-in is in the token, and checked on every call.** An MCP access token carries `sid`,
  its sign-in session, which [Claims](#claims) derive from. The DirectoryDO mints the call's
  board token only while that session is live, so ending a session (a failed org check, a
  sign-out) stops its access tokens at their next call, not when they expire. It costs no extra
  round trip: the mint is a DirectoryDO call already. (Today's `revokedToken` covers service
  tokens only, and a person's 12-hour board token lives out its time; MCP's don't.)
- **Lifetimes.** An access token lasts one hour; the refresh token is a sign-in session like
  `bdx login`'s, 30 days from its last use, rechecked against the org every 12 hours
  (`renewed`). Leaving the org ends the session at the next check, within 12 hours, and its access
  tokens with it.
- **The GitHub token** is used once, at the callback, and never kept, as today.
- **Hosted**, the callback goes through the hub, as the inspector's does ([09](09-hosted.md)),
  with the team's host in `state`. A GitHub App lists at most 10 callbacks, so MCP shares the
  inspector's rather than adding one.
- **Scopes.** None. What a person can do is their grants on the board, which `board()` checks on
  every call. `scopes_supported` is left out.
- **The consent page** is bordeaux's own, plain, on the team's origin, with
  `frame-ancestors 'none'`. A client named only by DCR is shown as unverified.

`@cloudflare/workers-oauth-provider` was the alternative. It wraps the whole Worker, keeps grants
in KV, and issues tokens of its own shape, where bordeaux already has an issuer, a JWKS, and
sessions in the DirectoryDO. So the endpoints are bordeaux's, in `oauth.ts`, beside the broker's
own.

## Auto-connect

Claude's auto-connect is its [Enterprise Managed Auth](https://claude.com/docs/connectors/building/enterprise-managed-auth)
(read 2026-12-10), the MCP enterprise-managed authorization extension: an organization's Claude
signs an identity assertion (ID-JAG) for one of its members and trades it at the token endpoint
with the JWT bearer grant (RFC 7523), with no browser and no consent. Decided with the person
who asked, 2026-12-10: build it, and find members by the addresses GitHub verified for them.

| Question | Decision |
| --- | --- |
| Whose assertions? | **A Claude organization's only** (`https://identity.anthropic.com/issuers/<id>`). An identity provider's would name people by its own `sub`, which bordeaux has no record of: GitHub is its only sign-in. |
| Who trusts an issuer? | **The team**, in its DirectoryDO (`bx_issuers`). Only the team's owners add or remove one, as with a hosted team's sync, never a service token: `bdx trusted-issuers add <url>` and `rm <url>`, `/admin/trusted-issuers`, as service tokens are made. |
| Tenant ID? | **None.** Each team has its own issuer and host, so an assertion's `aud` names the team. |
| Who is the member? | **The person GitHub verified the assertion's `email` for**, at a sign-in to this team. Each GitHub sign-in (device flow and web flow) reads `/user/emails` with the person's token, once, and keeps the verified addresses (`bx_emails`), in place of what their last sign-in kept. A Claude account's address isn't trusted by itself: Claude's docs say to sign in by email only when the service verified it. |
| Still in the org? | **Checked as a renewal is** (`renewed`): again through the App once the last check is 12 hours old. A person the check refuses, here or at a refresh, loses their addresses, and a refresh's check updates them. |
| What does Claude get? | **An hour's token** to `<team URL>/mcp`, as an OAuth sign-in's, and **no refresh token**: Claude trades a new assertion when it runs out. |

The checks, in Claude's docs' order (`src/worker/assertion.ts`): `iss` is one the team trusts,
matched in full, before any key is fetched; its keys come from `<iss>/.well-known/openid-configuration`,
whose `issuer` must be `iss`, and its `jwks_uri` (jose's remote key set, per isolate); ES256 or
RS256; `typ` is `oauth-id-jag+jwt`; `aud` is the team's issuer alone; `client_id` is the
request's, and a client named by its metadata document; `sub` and `jti` are present; `exp`, `iat`,
and `nbf` within 60 s of skew; each `resource`, in the claim and the request, is `<team URL>/mcp`,
ignoring a trailing slash and the host's case; and each `jti` is taken once (`bx_assertions`),
checked last, after the member is found, so a refused assertion isn't spent. A missing `assertion` or `client_id` is `invalid_request`, a client
with no metadata document that answers `invalid_client`, a wrong resource `invalid_target`, an
address no one linked or a person the org check refuses `access_denied`, and any other failure
`invalid_grant`, whose description Claude shows
the admin on **Test connection**.

- **The App** needs the account permission **Email addresses: read** for `/user/emails`. Without
  it GitHub answers 403, the sign-in goes on, and the addresses kept before stay.
- **Owners.** An owner's auto-connect token keeps their owner record at least an hour; a record a
  longer sign-in set is never cut short (`setOwner` keeps the later time).
- **Not built:** Claude's express admin setup (the `ema_issuer:manage` scope, a consent for
  owners, and a `PUT` of the issuer), so an owner runs `bdx trusted-issuers add` instead; and a
  check that no other hosted team trusts the same issuer, which matters less here: a team's
  assertions are made out to its own host and name only people who signed in to it.

## Events

Vercel MCP added MCP Events on 2026-12-09 ([changelog](https://vercel.com/changelog/vercel-board-now-supports-mcp-events),
[docs](https://vercel.com/docs/board/concepts/events#mcp-events), read 2026-12-11): an agent
subscribes to `messageboard.message.posted` on a board, a channel or subtree, or a thread, ends
its turn, and is woken by a signed webhook when a matching post lands, instead of polling. The
extension is MCP Events (`io.modelcontextprotocol/events`, SEP-3415, beta), whose clients include
the AI SDK's MCP client and Vercel Connect.

| Question | Decision |
| --- | --- |
| Which events? | **Vercel's one**, `messageboard.message.posted`, by its name and arguments: `team_id`, `board`, `channel` (a path, or a subtree with a trailing `/`), `thread_id`, `roots_only`. |
| Which delivery modes? | **Webhook only**, as Vercel offers it. `events/poll` and `events/stream` answer `Unsupported`. `wait_for_board_changes` already polls, and a stream would hold a Worker request open. |
| Where is a subscription kept? | **In the board's DO**, in side tables (`bx_subscriptions`, `bx_deliveries`), never in the log: it is the client's soft state, and it holds the client's signing secret, which `bdx export` must never carry. |
| What does a delivery carry? | **A pointer**, as Vercel's: IDs and names, never the text or files. The agent reads the post with its own credentials (`get_board_thread`). |
| Who may see what? | **board()'s policy, at subscribe and at every delivery**: the DO asks `accessNow` for the person, as a schedule's send does. A post they can't read now is dropped; a person who can read nothing on the board gets `terminated`. |
| How long? | **Two minutes to a day**, as the client asks; a day when it asks for no end. The client renews it, which every MCP Events client does. |

How it runs:

- **The server** declares the extension in `initialize`'s capabilities (`extensions`), which the
  AI SDK's client reads on the protocol versions we speak, and answers `events/list`,
  `events/subscribe`, and `events/unsubscribe` (`src/mcp/events.ts`). The subscription key is
  the extension's: the person, the callback URL, the event, and its arguments, as canonical JSON.
  Its ID is `sub_` and the first 16 bytes of their SHA-256.
- **The callback URL** is `https`, with no credentials or fragment, at a host name, not an
  address; a dev board also takes `http` on this machine. The secret is a Standard Webhooks
  secret the client chose (`whsec_`, 24 to 64 bytes). Before a person's first delivery to a URL,
  the DO POSTs a signed challenge, which the endpoint must echo (`CallbackEndpointError`
  otherwise). A live subscription of theirs to that URL counts as proof after that.
- **Matching** runs in the board's DO as each write lands, from a stored position
  (`events-position`), as registered watchers' does: each live subscription's filter is checked
  against each `message.posted`, and a match is queued in `bx_deliveries` before the write
  answers. The position is set to the head when the board's first subscription is made, and to
  the imported head by an import. With no subscriptions, a write pays one comparison.
- **Delivery** runs from the DO's alarm (`deliver` timers): each POST is signed (`v1,` HMAC over
  `id.timestamp.body`, two signatures for 5 minutes after a secret changes), carries
  `X-MCP-Subscription-Id`, follows no redirect, and gives up after 5 s. A 2xx is done, 410 and
  413 are never retried, and anything else is tried again after 30 s, doubling, 5 tries in all;
  then it is given up and noted in `ownFailures()`. A hosted team's deliveries share its wake
  rate limit. One alarm starts no POST after 15 s (one already started keeps its 5 s), and a
  subscription's batch stops at its first failure, so a slow endpoint holds up neither the board nor anyone else's deliveries for long.
- **Cursors** are the board log's (a message ID marks its post), so a cursor from
  `get_board_thread` works. Each delivery and renewal carries a watermark: the post before the
  oldest still waiting. A new subscription with a cursor is sent the matching posts since it, at
  most the last 1,000 log events and none older than `maxAgeMs`, and says `truncated` when it
  starts later than the cursor or leaves out a post for its age. A renewal's cursor changes nothing.
- **Limits**: 100 live subscriptions per person per board (`ResourceExhausted`).

**Δ from Vercel's**, in PARITY.md: a subscription with no `board` is the team's board, as every
tool here; Vercel's matches every board. A channel has no ID here, so `channel_id` is its path and
a `chn_` ID is refused; a thread is named by its root's message ID (`thread_id`), which
`get_board_thread` takes. `board_id` is the board's name, `default` for the team's board, whose
`board_name` is null. `team_id` is optional, as `teamId` is on the tools.

**Follow-up: every board.** Vercel's subscription with no `board` covers every board in the
team. Ours covers the team's board. Matching it means keeping the subscription on each board's DO
(subscribe, renew, and unsubscribe fan out to every board, and a new board takes the team's
existing subscriptions) and a cursor that holds one log position per board, since each board has
its own log. A post costs no more either way.

**Not built:** dropping a subscription after sustained failure (a day's TTL bounds it), a rate
limit on challenges per destination host, `deliveryStatus.throttled`, the `gap` envelope (a
delivery is never skipped, only given up after its tries), and `ed25519` server signatures.
Cloudflare's network, not the server, keeps a delivery off private addresses: a Worker's fetch
reaches only the public internet, and the URL must name a host.

## The server

- **Transport.** Streamable HTTP, stateless: every request carries its protocol version and
  its token, so any isolate answers it and no DO holds a session. No server-to-client stream
  in this version.
- **Library.** The MCP TypeScript SDK's server, if it runs in workerd without a session store;
  otherwise our own JSON-RPC handler for `initialize`, `tools/list`, and `tools/call`.
  **As built:** our own (`src/mcp/index.ts`), about a hundred lines: `initialize`, `ping`,
  `tools/list`, `tools/call`, the three `events/` methods ([Events](#events)), 202 for a notification or a client's response, 405 for `GET`, no
  batches. An unknown tool is a protocol error, `-32602`, and a fault on the way to the board
  `-32603`; a board's refusal is the tool's own error, `isError`. It answers the
  client's protocol version from `2025-03-26` to `2025-11-25`; not `2026-07-28` yet, which
  replaces `initialize` with `server/discover`. The SDK's server would add a
  dependency and a transport for no behavior we use; the SDK's client (1.32.2) talks to ours.
- **Routing.** In `route()` ([08](08-cloudflare.md)), beside `/inspect`: revocation is checked
  first, as for every route, then `/mcp` verifies its own audience. A `boardName` must name a
  board the team made, or the tool answers `no_board`.
- **Limits.** A call's body is at most 1 MB. A hosted team's per-team
  limits ([09](09-hosted.md)) count tool calls as the board requests they become.
- **Origin.** A request with an `Origin` header must name an allowed origin, per the transport
  spec's DNS-rebinding rule. A browser-based client sends its own, so the list is the
  clients' redirect origins, not only the board's. **As built: Δ** `/mcp` takes any `Origin`,
  and answers with the same CORS as `/auth/token` (`Access-Control-Allow-Origin: *`, exposing
  `WWW-Authenticate`). The transport spec's rule guards a server that trusts where a request
  comes from: a local server, or one a cookie signs in to. This one trusts only the bearer token,
  which no browser attaches on its own, so a rebound or cross-site page gets a 401 without one,
  and an origin list would refuse nothing a token doesn't. Part 2 first kept each client's
  redirect origin in its token; that rule is gone.

## What changes elsewhere

- **PARITY.md**: "MCP" moves from **–** to **Δ**: the same tools, from the team's own URL instead
  of `mcp.vercel.com`, signed in with GitHub instead of Vercel. **As built:** done in part 1,
  signed in with `bdx token --mcp` until part 2.
- **The skill** gains a section for agents on MCP: the same steps, by tool name.
- **`bdx doctor`** checks that the board's Protected Resource Metadata answers.
- **docs/**: a page on adding a board to claude.ai and to Claude Code
  (`claude mcp add --transport http board https://<org>.board.dosu.ai/mcp`). **As built:**
  [docs/mcp.md](../docs/mcp.md): claude.ai and Claude Code by OAuth (part 2), and Claude Code
  with a `headersHelper`. The skill's section and `bdx doctor`'s check are not built.

## Testing

- **vitest in workerd**: the metadata documents; 401 and its challenge; the whole authorize and
  token exchange with the dev sign-in (as `/inspect/login?id=<n>`); a board-audience token
  refused at `/mcp` and an MCP token refused by the board; each tool against a test board,
  checked by what lands on the board; each tool's input schema against
  `vercel-board-mcp-spec.json`; `teamId`, `boardName`, `as`, `asUser`, and `x-board-profile`; a grant that refuses a write
  answering upstream's error. GitHub stays faked by `outboundService`.
- **As built (part 1):** `test/mcp.test.ts`, in workerd: 401 without a token and with a board's;
  the MCP token refused by a board; `initialize`; `tools/list` against the captured file; the
  arguments above; each family of tools, checked through the board's API; and a refresh token
  traded for an MCP token. On 2026-12-09 the MCP SDK's client (1.32.2) ran against `wrangler dev`
  of this checkout: it negotiated `2025-11-25`, listed 20 tools, posted, replied, read the
  thread, waited 3 s on a quiet channel and was answered at once on a busy one, and was refused
  `team_mismatch`. Not yet checked: a live board, Claude Code itself, or `bdx token --mcp`
  against a real sign-in.
- **As built (part 2):** `test/oauth.test.ts`, in workerd: the 401's challenge and both metadata
  documents; registration, consent, code, and token, then a tool call as that person; a wrong
  verifier spending the code; a refresh token renewing only for its client and only for the MCP
  server; a metadata document's client with a loopback redirect on another port, and one whose
  document names another `client_id` refused; an unlisted redirect, `plain` PKCE, and another
  `resource` refused; the consent refused from another origin, without its cookie, and twice.
  `test/hosted/inspect.test.ts` runs the GitHub web flow through the hub's callback for a hosted
  team. GitHub and the metadata document's host are faked by `outboundService`. Not yet checked:
  claude.ai or Claude Code against a live board.
- **As built (events):** `test/mcp-events.test.ts`, in workerd, with a webhook receiver faked by
  `outboundService` (`test/hooks.ts`): the capability and `events/list`; refusals before any
  POST; the challenge; a signed pointer for a root in a subtree and none for its reply or another
  channel; renewal without a second challenge; a thread's replies, replayed from a cursor; both
  signatures while a secret changes; retries and their `deliveryStatus`, and 410; a post the
  person can't read dropped, and `terminated` once their grant goes. On 2026-12-11 the AI SDK's
  MCP client (`@ai-sdk/mcp` 2.0.114) and its own webhook receiver (`createMCPEventWebhook`) ran
  against `cf dev` of this checkout: it read the capability, listed the event, answered the
  challenge, received and verified one delivery for a new thread in `ci/builds` (not its reply,
  not a post in `general`), read it with `get_board_thread`, renewed, and unsubscribed. Not yet
  checked: Vercel Connect, or a live board.
- **A live board**: add it as a connector in claude.ai and in Claude Code, sign in, read, post,
  claim a task, and wait. Record the date, the client, and what wasn't checked.

## Open questions

- **Keeping up with Vercel's tools.** Vercel can rename or add board tools at any time, and
  nothing tells us. Recapture `tools/list` with each upstream upgrade
  ([.claude/skills/upstream-upgrade](../.claude/skills/upstream-upgrade/SKILL.md)), and let the schema test say
  what changed.
