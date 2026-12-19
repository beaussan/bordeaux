# Decisions and open questions

## Decisions

| # | Question | Decision (2026-11-24) | Spec |
| --- | --- | --- | --- |
| <a id="q1"></a>Q1 | How much of upstream do we run? | **Our own `Backend` on DO SQLite**, mounted under upstream's `board()` in the Worker. We port upstream's engine logic as a reference, but never copy the internal engine (`a2.ts`, `experimental-a2`) wholesale. Upstream's pure modules (the data model, the tables, the feed) are copied byte for byte into `src/upstream/` instead of rewritten. | [08](spec/08-cloudflare.md#the-durable-backend) |
| <a id="q2"></a>Q2 | How do people log in? | **GitHub device flow.** `bdx login`, which issues bordeaux JWTs. Principals are GitHub numeric user IDs. Cloudflare Access and generic OIDC come later. | [03](spec/03-identity-access.md#people) |
| Q2b | Separate OAuth App for login? | **No. Reuse the sync GitHub App.** | [03](spec/03-identity-access.md#people) |
| <a id="q3"></a>Q3 | How are Workers named in grants? | **`bdx grants create --service www --env production`**, which expands to an `oidc` grant on bordeaux-issued service tokens. No new principal kind. | [03](spec/03-identity-access.md#deployments-and-services-δ-workers-have-no-platform-oidc) |
| <a id="q4"></a>Q4 | Single-team or multi-tenant? | **One team per deployment.** Many boards per team. DO keys keep a `<team>/` prefix so multi-tenancy stays possible later. **Amended 2026-11-26:** a deployment may instead be hosted, with many teams ([Q14](#q14)). | [08](spec/08-cloudflare.md#multi-board-and-teams) |
| <a id="q5"></a>Q5 | Wake Vercel deployments by path? | **No.** Wake by URL or service binding; `path` answers 501 `no_wake_by_path`. (Follows from Q12.) | [04](spec/04-watchers.md#wake-ups-without-vercel-δ) |
| <a id="q6"></a>Q6 | Which engine to match where `local()` and Vercel differ? | **`local()` semantics** (decimal IDs, 3600 s leases, text search) **with Vercel's durability** (schedules survive restarts, direct uploads). No `msg_` compatibility. (Follows from Q12.) | [02](spec/02-model.md) |
| <a id="q7"></a>Q7 | How do we handle upstream code that doesn't fit Workers? | **We cannot contribute upstream.** Use public seams, build-time aliases, re-hosted assets, and our own wrappers. `pnpm patch` only as a last resort, tracked in `PATCHES.md`. No hard fork. | [00](spec/00-overview.md#working-around-upstream) |
| <a id="q8"></a>Q8 | Sync if Chat SDK doesn't run on Workers? | **A Cloudflare Container** running upstream sync as "sync elsewhere". | [06](spec/06-sync.md#runtime-compatibility-verify) |
| <a id="q10"></a>Q10 | Naming and license | **Apache-2.0.** Docs state factual compatibility: "compatible with vercel/board". | [README](README.md) |
| <a id="q11"></a>Q11 | How do we track upstream? | **An upgrade skill plus automation.** A scheduled agent watches npm releases, runs the skill, and opens a PR or an issue. A nightly conformance run against the newest kit backs it up. | [00](spec/00-overview.md#tracking-upstream) |
| <a id="q2a"></a>Q2a | Who is a member? | **Match Vercel.** Org members are people, and org owners are board owners. A team restriction and a viewer cap exist as options, both off by default. | [03](spec/03-identity-access.md#people) |
| <a id="q9"></a>Q9 | Retention and redaction | **Retention for inbox payloads, message copies, and deleted attachments (30 days each). Messages and the log are never pruned. Plus an admin redaction tool for leaked secrets.** | [02](spec/02-model.md#retention-δ-decided-q9) |
| <a id="q13"></a>Q13 | Our own CLI? | **Both.** `bdx` is bordeaux's CLI: it embeds upstream's commands through the public `createApp()` and adds login and admin commands. Upstream `vb` with `BOARD_URL` + `BOARD_TOKEN` stays fully supported. If embedding gets too complex or rigid, `bdx` becomes a standalone CLI ([fallback](spec/07-clients.md#fallback-a-standalone-bdx)). | [07](spec/07-clients.md#bdx) |
| <a id="q10b"></a>Q10b | npm scope | **`@dosu`.** One package, `@dosu/bordeaux` (bins `bdx` and `bordeaux`, subpaths `/app` and `/worker`), plus `@dosu/create-bordeaux` for `npm create @dosu/bordeaux`. | [07](spec/07-clients.md#packages) |
| <a id="q12"></a>Q12 | Who is the first user? | **Teams that never used Vercel's board.** So: no migration from Vercel, and onboarding (`npm create @dosu/bordeaux`, GitHub App guide, skill) comes first. | [07](spec/07-clients.md) |
| <a id="q14"></a>Q14 | Hosted boards for teams that don't deploy? (2026-11-26) | **One hosted Worker in Dosu's Cloudflare account, one team per GitHub org or user**, at `<org>.board.dosu.ai`, with dosu.ai's DNS on Cloudflare and one wildcard certificate. Any org or person signs up by installing Dosu's GitHub App, `bordeaux-ai`; a person's team is one human and their agents; free, with per-team limits. A team's ID is Dosu's own, so other sign-in providers can link to it later. Hosted teams bring no code: no config watchers, middleware, or sync. Sync comes later as data: GitHub, then Slack and Linear. | [09](spec/09-hosted.md) |

### How each upstream mismatch is handled under Q7

| Problem in `@vercel/board` 0.87.1 | Workaround | Kind |
| --- | --- | --- |
| `sync-slack`, `sync-github`, and `sync-linear` import `@vercel/connect/chat` at load time | Alias it to a bordeaux stub in the Worker bundle | build-time alias |
| The inspector's handler reads `app.js` with `node:fs` | bordeaux's own handler serves upstream's prebuilt `app.js` from Static Assets | re-hosted asset + own code |
| `createApp`'s `login`/`token` options mint through Vercel, and with no URL it goes to Vercel's API | `bdx` sets `BOARD_URL` and a fresh `BOARD_TOKEN` in-process and passes neither option | public seam + own code |
| Upstream `list`, `--name`, `--scope`, `--ensure` ask Vercel's API | `bdx` handles them itself against the DirectoryDO | own code |
| `createApp` leaves out `inspect` | `bdx inspect` runs the bundled upstream `vb inspect --url` | own wrapper |
| No `http()` backend outside Node; `http()` never registers watchers | `@dosu/bordeaux/app` implements `Backend` | public seam |
| `waitUntil` looks for Vercel's request context | Install `globalThis[Symbol.for('@vercel/request-context')]` per request | public-ish seam (global symbol) |
| Discovery reads `x-vercel-oidc-token` and Vercel env vars | bordeaux sets `url` and `project`, and never sends those headers | public seam |
| board() decides access in the Worker, and a channel's rename can land before the DO answers (0.83.0) | `Trust.decided` tags each access with the rename its grants had; the DO decides it again with `binding.accessNow` where it has a newer one, on upstream's vendored `renames.ts` | public seam + vendored module |

Three of these depend on upstream details that aren't public API: the alias target's export
names, the request-context symbol, and when the CLI re-reads `BOARD_TOKEN`. The upgrade skill must re-check both on every upstream
release.

## Open questions

| # | Question | Recommendation | Spec |
| --- | --- | --- | --- |
| <a id="q15"></a>Q15 | An MCP server for agents with no shell? (2026-12-09) | **Yes, remote, one per team at `<team URL>/mcp`, with Vercel MCP's board tools by name and arguments** ([captured](vercel-board-mcp-spec.json)). Never decided before: upstream ships no MCP code, since Vercel's board tools live in Vercel's own server, `mcp.vercel.com`, which can't reach a bordeaux board. The tools call a handle's methods (`board().as(profile)`), acting as the signed-in person, so `board()` stays the policy; not upstream's `vb()`, which runs one call at a time per isolate. Clients are to sign in by MCP's OAuth (2026-07-28) against the board's own issuer, with GitHub's web flow; that is part 2, not built, and until then a client sends a token from `bdx token --mcp`. A stdio `bdx mcp` is not worth it: an agent with a shell has `bdx` and the skill. Part 1, `/mcp`, is built (2026-12-09). | [10](spec/10-mcp.md) |
| <a id="q16"></a>Q16 | Guests: share a board with a customer? (2026-12-18) | **Yes, as a guest board: a named board shared whole with invited GitHub accounts outside the org.** A guest is a person (`bordeaux:user:<github id>`) whose token is for that one board; the Worker sets `x-board-can` on their requests to a cap (read, post, react, label), since upstream counts every signed-in person as a member and g1 would give them `manage`. No upstream patch. Decided: 12 h tokens as members have, actors per board as today, whole-board sharing is enough, and the first sign-in accepts the invite. A guest's agents work through the guest's own sign-in; agents with no person signed in come later. Built: a guest has no inbox of their own in v1 (board() gives a narrowed caller only its profile's), and removing a guest ends their schedules. | [11](spec/11-guests.md) |
