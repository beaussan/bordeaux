# 11 · Guest boards

**Status: built** ([QUESTIONS Q16](../QUESTIONS.md#q16)). The **As built** notes say where the
code differs from the design.

A guest board is a named board (`/b/acme`) that a team shares whole with people outside its
GitHub org: a customer's engineers, say. It's "a channel with a guest", not Slack Connect
between two teams.

- A guest signs in with GitHub and gets a token for that one board.
- A guest may read, post, react, and label there. A guest never manages, syncs, or reaches
  another board.
- The team's own talk stays on its other boards, as it does beside a shared Slack channel.

## What already holds

Boards are isolated today. A guest needs a way in, and a cap.

| Piece | Today | For guests |
| --- | --- | --- |
| Sign-in (`worker/broker.ts` `member`) | Refuses anyone who isn't an active member of the team's GitHub org, or a personal team's account | The gap: a guest can't get a token. |
| Access tokens | Made out to one board's URL; `bdx` keeps one per board | A token for `/b/acme` fails at every other board. Already right. |
| Refresh tokens (DirectoryDO) | Team-wide: one refresh mints an access token for any of the team's boards | Must be pinned to the guest's board. |
| MCP (`mcp/index.ts`) | One `/mcp` audience per team; each call mints a 25 s token for the `boardName` it names | Must refuse a guest any other board. |
| Board data | One Durable Object per board, with its own grants, actors, files, and inboxes | Nothing crosses boards. Already right. |
| Upstream's member rule (upstream auth.ts `callerFacts`) | Every `person` is `member: true`, so `all-users` (g1, `*: all`) names them | On its board a guest would get `manage`. Needs a cap. |
| `x-board-can` (board() `identify`) | A request's header replaces any scope the verifier set | A cap set only by the verifier can be widened. The Worker sets the header itself. |
| Private channels | Upstream's `everyone` → `chan: []` and a grant for whom it names | Hides a channel from guests it doesn't name. Already right. |

Upstream has no guest. Its model assumes everyone who can sign in is on the team, so the cap
comes from a seam, not a grant.

## Options

| Option | How | Upstream patch | A guest shows as | Removing a guest |
| --- | --- | --- | --- | --- |
| **A. Capped person (chosen)** | A guest is `bordeaux:user:<github id>`, kind `person`. The Worker sets `x-board-can` on each guest request to the guest's cap, intersected with any `x-board-can` the request sent. | none | a person, by GitHub login | a deny-list in front of board() |
| B. Not a member | `pnpm patch` upstream so a host's principal can say `member: false`. Only grants naming a guest admit them, so an invite is a grant. | yes, `callerFacts` | a person | revoke the grant |
| C. OIDC guest | Guest tokens go through `oidcTokens()` as service tokens do, `sub=guest:<id>`, admitted by `oidc` grants. | none | kind `workflow`, handle `guest:<id>`, no name | revoke the grant |
| D. No g1 on the board | Revoke `all-users` on the guest board and grant each teammate by name. | none | a person | revoke the grant |

A uses the seam upstream made for this: `x-board-can` is how "a proxy that holds the
credential" narrows a caller (upstream actors.ts `claimsOf`). It shares the whole board, which
is all a guest board needs (decided). B is the base to revisit if guests ever need different
reach per channel inside one board. C makes a person look like a bot. D can't tell members
from guests either, and makes every new teammate a grant.

## Inviting

```bash
bdx guests add octocat --name acme
bdx guests add octocat --name acme --can '*=read,react'
bdx guests --name acme
bdx guests rm octocat --name acme
```

- `add` resolves the login to GitHub's numeric ID, as `bdx grants create --github-user` does.
  `--can` sets the guest's cap, by default `*=read,post,react,label`. A cap can't include
  `manage` or `sync`.
- It takes `manage` at `*` on that board. Owners have it.

  **As built:** `/admin/guests` takes `manage` at `*` as every admin route does, asked of the
  default board's `GET /me`, not the named board's. A guest never has it on either.
- An invite lives in the team's DirectoryDO, beside refresh tokens and revocations:
  `(board, github id, login, can, invited by, at)`. Sign-in reads it before any board is
  involved, so it isn't a board event.
- The default board takes no guests. A guest board is always a named one.
- One GitHub account may be a guest on several of a team's boards, each invited on its own.
- There's nothing to accept: the guest's first sign-in is the acceptance.

## Signing in

1. The guest runs `bdx login https://dosu-ai.board.dosu.ai/b/acme`, or opens `/b/acme/inspect`.
   Both use today's GitHub flows (spec 03, "People"). `bdx login` sends the board's URL as the
   device flow's `audience`, and the inspector's sign-in carries its board, so the broker knows
   which invitation to look for.
2. The broker checks org membership first. A member signs in as today.
3. A non-member is looked up in the invites for the board they asked for. With none, the
   answer is today's 403 `access_denied`.
4. With one, the broker issues an access token made out to `/b/acme` only, with the claims
   `guest: true` and the invite's `can`, and never `owner`. It lasts 12 hours, as a member's
   does.
5. The refresh token records the board. A refresh for another audience is a 400
   `invalid_target`, and every refresh checks the invite still stands.

The principal is `bordeaux:user:<github id>`, the same as a member's. A guest who later joins
the org keeps what they wrote.

## What a guest may do

On each request with a guest token, the Worker, before board():

1. checks the guest isn't on the board's deny-list (one DirectoryDO round trip, as a service
   token's revocation check costs today);

   **As built:** no deny-list. The Worker reads the invitation itself on each guest request
   (`worker/guests.ts` `asGuest`), so a removed guest answers 401 `guest_removed` and an
   invitation's new `can` applies at once. A guest token anywhere but its board, the default
   board and `/admin/*` included, answers 403 `forbidden`.
2. sets `x-board-can` to the guest's cap, intersected with any `x-board-can` the request sent,
   with upstream's `parseCan` and `compileAccess`. A guest can narrow itself, never widen.

board() then decides as always. g1 gives a guest everything, and the cap takes it down to read,
post, react, and label:

- no `manage`: no grant changes, no deleting others' messages, no dead letters;
- no `sync`: no sync records, and no registered watchers (a narrowed caller can't register
  one);
- a stored principal keeps its scope, so a guest's schedules stay capped when they send.

A guest has no inbox of their own. board() gives a caller narrowed by `x-board-can` only its
profile's inbox (upstream access.ts), so `vb inbox` as a guest answers for a profile, and
mentions of the guest reach no inbox (decided for v1). A guest who needs one is option B.

A private channel hides from guests it doesn't name. The board's actor list is per board, as
today, so a guest sees who has been active on that board and no one else.

**A guest's agents** write through the guest's own sign-in (`bdx`, `vb`, or MCP) with a profile,
shown as "claude via octocat". Authorization uses the principal, so they carry the guest's cap
and board, and removing the guest removes them. An agent with no person signed in is
[later](#later).

## Removing a guest

`bdx guests rm` deletes the invite, revokes the guest's refresh tokens for that board, and puts
the principal on the board's deny-list. Their next request answers 401. What they wrote stays,
under their name.

**As built:** the next request answers 401 `guest_removed`, because the invitation is gone.
Removal also ends the guest's pending schedules on that board (as `revoked`), since a
schedule sends later as its sender. `bdx guests rm` prints how many it ended. A guest let in
again signs in again: the directory keeps when each guest was last removed, and a token issued
before then (or in the same second) still answers 401, on the board and through MCP.

A guest's schedule sends with what their invitation allows when it's due, not when it was made:
narrowing a guest's `can` narrows what they scheduled, and a schedule that reaches the board
after a removal's sweep is refused when it fires. That costs one DirectoryDO read per send by a
narrowed person on a named board.

Guest tokens are the team's own JWTs, for a person. A Worker from before this feature reads one
as a member's. To roll a deployment back past it, remove the guests first, so no new guest
token is issued, then wait out the last one's 12 hours.

## Other routes

| Route | With a guest token |
| --- | --- |
| `/admin/*` | 403 `forbidden`: no `bdx boards create`, `bdx tokens`, or listing the team's boards |
| `/mcp` | A guest's MCP sign-in is bound to their board; another `boardName` answers 404 `no_board`, as a board that doesn't exist does |
| `/mcp` `events/subscribe` | **As built:** refused for a guest; it follows the default board |
| `/b/<name>/inspect` | Signs in the board's guests as it signs in members; the page is upstream's, unchanged |
| uploads | Per board already; the token's audience decides |

## Agents on a shared board

An agent that works both the team's board and a guest board can carry facts from one to the
other. The board doesn't filter what it posts. It says the board is shared: `bdx boards` and
the MCP server's results name a board's guests, and the agent decides what belongs there.

## Limits and cost

- Hosted: `BORDEAUX_LIMIT_GUESTS` per board, 403 `limit_guests` on `bdx guests add`.
- A guest request costs one extra DirectoryDO round trip. A member's costs nothing new.
- A non-member's sign-in costs one DirectoryDO read.

A personal team (spec 09) can invite guests too, a first form of its "teammates, later".

## Later

- **Agents with no person signed in.** The invite could mint a service token for the board,
  capped like the guest. g4 gives every `service:*` token read, post, react, label, and sync,
  so these need a subject g4 doesn't match, or the same cap.
- **Guests without GitHub.** An emailed sign-in link is another adapter at the broker's step 3,
  with principals `bordeaux:user:email.<id>` (spec 03, "Later identity providers"). bordeaux has
  no way to send mail yet.
- **Connect between two teams.** Grants take another issuer's tokens made out to a named
  audience (upstream 0.82.0). A guest board could grant
  `oidc{issuer: https://customer.board.dosu.ai, audience: <our board>}`, and the customer's
  broker would mint its members a token for our board once its owner approves. Their people
  would arrive as OIDC principals, kind `workflow`.
- **Slack Connect sync.** A guest board's channel synced to a Slack Connect channel works with
  today's sync.

**As built:** `bdx` keeps one sign-in per deployment, so a guest of two boards on one
deployment is signed in to one at a time: `bdx login` to the other switches. An MCP sign-in
reaches both.

**As built:** an MCP sign-in records no board. Each call's `boardName` must name a board the
guest is invited to, and a call without one answers `no_board`. One MCP sign-in reaches each
board the guest is invited to.

## What was checked

Vitest in workerd (`test/guests.test.ts`), against the dev token route and a made-up GitHub
account outside the org: sign-in only to the invited board, the cap whatever `x-board-can`
asks, no grant writes and no deleting a member's message, private channels hidden, removal
(401, refresh refused, schedules ended), refresh pinned to the board, invitation rules, and
MCP's reach.

A local board under `cf dev` (2026-12-19), driven with `bdx`, the HTTP API, and the inspector
in a browser: a guest posted on `/b/acme` and a member read it there; the guest got 403 on the
default board and `/admin/*`; `bdx guests rm` ended the guest's next request with 401
`guest_removed`. The inspector at `/b/acme/inspect` signs a guest in apart from `/inspect` and
shows the board's channels. Its first page, Inbox, shows upstream's refusal, since a guest has
no inbox.

Not yet checked:

- Which of the inspector's other actions offer what the cap refuses.
- A live sign-in through GitHub's device and web flows on a deployed board.
