// A team's boards (spec 08, "Multi-board and teams"): the default board at the deployment's URL,
// and named ones at `/b/<name>/`. Each is its own board() and its own Durable Object, and its URL
// is the audience of the tokens made out to it, so one board's token isn't another's.
import { board } from '@vercel/board'
import { oidcTokens } from '@vercel/board/access'
import type { SyncSecrets } from '../sync/index.ts'
import { slackApps, slackSigned } from '../sync/slack.ts'
import { bordeauxTokens, directory, issuerKeys } from './auth.ts'
import { durable } from './backend.ts'
import type { BordeauxEnv } from './env.ts'
import { configOf, teamSyncOf, type SyncProvider } from './config.ts'
import { asGuest } from './guests.ts'
import { Lru } from './lru.ts'
import { boardUrl, mcpAudience, type Team } from './team.ts'

export { boardUrl }

/**
 * A board's name: 1 to 64 letters, numbers, and `._-`, matched whatever its case (as upstream's).
 * Δ Never `default`: that is the default board's own key (`boardKey`), so a board by that name
 * would be the default board under a second URL.
 */
export const BOARD_NAME = /^(?!default$)[a-z0-9][a-z0-9._-]{0,63}$/i

/** Whether this deployment issues tokens made out to `audience`: one of its boards, or its MCP server (spec 10). */
export const takesAudience = (team: Team, audience: string) => audience === mcpAudience(team) || boardNamed(team, audience) !== undefined

/** The board a URL of the team's names: null for the default, a name, or undefined for none. */
export function boardNamed(team: Team, url: string): string | null | undefined {
  const base = team.url.replace(/\/+$/, '')
  const at = url.replace(/\/+$/, '')
  if (at === base) return null
  const found = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/b/([^/]+)$`).exec(at)
  return found && BOARD_NAME.test(found[1]!) ? found[1]!.toLowerCase() : undefined
}

/** board() per team and board, for the boards this isolate served most recently, and the sync it was built with. */
const handles = new Lru<string, { board: ReturnType<typeof board>; team: Team; synced: string }>(500)

/**
 * A hosted team's providers, built from its rows by the Worker's `teamSync` (spec 09): each
 * provider the team has rows for and is linked to.
 */
function teamProviders(env: BordeauxEnv, team: Team): Record<string, SyncProvider> {
  if (!team.sync) return {}
  const built: Record<string, SyncProvider> = {}
  for (const [key, given] of Object.entries(teamSyncOf(env))) {
    const rows = team.sync.rows.filter((row) => row.provider === key)
    // The team's access token on the platform, as its directory keeps it (Linear's, Slack's).
    const link = team.sync.links[key]
    const provider = rows.length > 0 ? given.build(rows, link, () => directory(env, team).syncToken(key, link ?? '')) : null
    if (provider) built[key] = provider
  }
  return built
}

/** One board's providers, shared by its requests, alarm and admin routes. Hosted rows are default-only. */
export function syncOf(env: BordeauxEnv, team: Team, name: string | null): Record<string, SyncProvider> {
  if (env.BORDEAUX_HOSTED_URL) return name === null ? teamProviders(env, team) : {}
  const config = configOf(env)
  const own = name === null ? config.sync : config.namedSync?.[name.toLowerCase()]
  return Object.fromEntries(Object.entries(own ?? {}).filter((entry): entry is [string, SyncProvider] => entry[1] !== null))
}

/**
 * board() for the team's board named `name`, or its default board for null: one per isolate. The
 * handle keeps the team as the latest request found it, which its backend sends the board's DO.
 * A hosted team's default board is built again when its sync rows or links change.
 */
export function boardOf(env: BordeauxEnv, team: Team, name: string | null) {
  const key = name?.toLowerCase() ?? ''
  const synced = name === null && team.sync ? JSON.stringify(team.sync) : ''
  const kept = handles.get(`${team.id}/${key}`)
  if (kept && kept.synced === synced) {
    kept.team = team
    return kept.board
  }
  // Upstream's verifier: GitHub Actions, any issuer a grant names, and the board's own service tokens.
  const tokens = oidcTokens({ oidc: { [team.url]: issuerKeys(env, team) } })
  const config = configOf(env)
  const sync = syncOf(env, team, name)
  const entry = { team, synced } as { board: ReturnType<typeof board>; team: Team; synced: string }
  entry.board = board({
    backend: durable(env, () => entry.team, name),
    ...(config.middleware ? { middleware: config.middleware } : {}),
    ...(name === null && config.watch ? { watch: config.watch } : {}),
    ...(Object.keys(sync).length > 0 ? { sync } : {}),
    url: boardUrl(team, name),
    ...(name !== null ? { basePath: `/b/${key}` } : {}),
    // The verifier chain (spec 03): the board's own tokens, then upstream's.
    authenticate: async (request) => (await bordeauxTokens(env, team, request.credential, request.audience)) ?? tokens(request),
  })
  // Every request that reaches the board, from any route, a guest's held to their invitation (spec 11).
  const served = entry.board.fetch.bind(entry.board)
  entry.board.fetch = async (request: Request) => {
    const held = await asGuest(request, env, entry.team, name === null ? null : key)
    return held instanceof Response ? held : served(held)
  }
  handles.set(`${team.id}/${key}`, entry)
  return entry.board
}

/** Boards this isolate has seen exist, for 5 minutes: how long a board deleted elsewhere can still answer here. */
const known = new Lru<string, number>(2000)
const KNOWN_MS = 5 * 60_000

/** Whether the team has a board named `name` (the default board always is). */
export async function exists(env: BordeauxEnv, team: Team, name: string | null): Promise<boolean> {
  if (name === null) return true
  const key = `${team.id}/${name.toLowerCase()}`
  if ((known.get(key) ?? 0) > Date.now()) return true
  const found = await directory(env, team).hasBoard(name.toLowerCase())
  if (found) known.set(key, Date.now() + KNOWN_MS)
  return found
}

export const forget = (team: Team, name: string) => {
  known.delete(`${team.id}/${name.toLowerCase()}`)
  handles.delete(`${team.id}/${name.toLowerCase()}`)
}

/**
 * One Slack events URL for the deployment's app (spec 06). Each board's own upstream
 * webhook checks the signature again. Its channels() filters by channel and linked thread.
 */
export async function slackEvents(request: Request, env: BordeauxEnv & SyncSecrets, team: Team) {
  const { SLACK_SIGNING_SECRET: secret, SLACK_BOT_TOKEN: token } = env
  const config = configOf(env)
  if (!secret || !token || !config.namedSync) return new Response('not found', { status: 404 })
  const body = await request.text()
  const payload = await slackSigned(secret, request.headers, body)
  if (!payload) return new Response('invalid signature', { status: 401 })
  if (payload.type === 'url_verification') return Response.json({ challenge: payload.challenge ?? '' })

  const shared = (provider: SyncProvider | null | undefined) => {
    const app = provider && slackApps.get(provider)
    return app?.signingSecret === secret && app.botToken === token
  }
  const names: (string | null)[] = shared(config.sync?.slack) ? [null] : []
  for (const { name } of await directory(env, team).boards()) {
    if (shared(config.namedSync[name]?.slack)) names.push(name)
  }
  const responses = await Promise.all(names.map(async (name) => {
    const url = `${boardUrl(team, name)}/webhooks/slack`
    return boardOf(env, team, name).fetch(new Request(url, { method: 'POST', headers: request.headers, body }))
  }))
  // Ask Slack to retry if any board failed. The others deduplicate redeliveries.
  return responses.find((response) => !response.ok) ?? Response.json({ ok: true })
}
