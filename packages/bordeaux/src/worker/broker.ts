// The token broker (spec 03, "People"): GitHub's device flow signs a person in, the board checks
// they're in its GitHub org, and the board's own issuer hands them its tokens. The GitHub token is
// used once, here, and never kept.
import { directory, personClaims, personId } from './auth.ts'
import type { Session } from './directory.ts'
import type { BordeauxEnv } from './env.ts'
import { membershipOf } from './github-app.ts'
import { boardNamed, takesAudience } from './boards.ts'
import { boardUrl, mcpAudience, type Team } from './team.ts'
import { JWT_BEARER, oauth, oauthError, redeem } from './oauth.ts'
import { exchange } from './assertion.ts'
import { CORS } from './web.ts'

/** How long an access token lasts: the most `vb` and agents hold one before asking for another. */
export const ACCESS_TTL = 12 * 3600
/** How long a token for the team's MCP server lasts. */
export const MCP_TTL = 3600
/** How long a sign-in lasts without being used: each refresh starts it again. */
export const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000
/** How often a renewal checks the person is still in the org (spec 03). */
export const RECHECK_MS = 12 * 3600 * 1000

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

type Fetch = typeof fetch

const github = (send: Fetch, path: string, token: string, signal?: AbortSignal) =>
  send(`https://api.github.com${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'bordeaux' }, signal })

/** Who signed in: a member, or a guest of the board `guest` names ('' for any, an MCP client's). */
export type Who = { id: string; login: string; owner: boolean; guest?: string }

/**
 * Who a GitHub token belongs to, and whether they're a member (and an owner) of the team's org.
 * A member's verified addresses are kept for auto-connect (`linkEmails`). Someone who isn't one may
 * still be a guest of the board they asked for, `board` (spec 11): '' for whichever they're
 * invited to (an MCP client's sign-in), null or undefined for none.
 */
export async function member(env: BordeauxEnv, send: Fetch, team: Team, token: string, board?: string | null): Promise<Who | Response> {
  const user = await github(send, '/user', token)
  if (!user.ok) return oauthError(502, 'server_error', `GitHub didn't say who signed in: ${user.status}`)
  const { id, login } = (await user.json()) as { id: number; login: string }
  // A personal team's one person is the account itself, and its owner (spec 09).
  if (team.person !== undefined) {
    if (String(id) === team.person) return linked(env, team, { id: String(id), login, owner: true }, token, send)
    return (await guestSignIn(env, team, String(id), login, board)) ?? oauthError(403, 'access_denied', `${login} can't sign in to a personal board: only its owner can`)
  }
  const org = team.org
  if (!org) return oauthError(500, 'server_error', "this board has no GitHub org to check members against: set BORDEAUX_GITHUB_ORG")
  // Outside collaborators aren't members, as on Vercel (decided, Q2a).
  const found = await github(send, `/user/memberships/orgs/${encodeURIComponent(org)}`, token)
  const membership = found.ok ? ((await found.json()) as { state?: string; role?: string }) : null
  if (membership?.state !== 'active') return (await guestSignIn(env, team, String(id), login, board)) ?? oauthError(403, 'access_denied', `${login} isn't a member of ${org} on GitHub`)
  return linked(env, team, { id: String(id), login, owner: ownerOf(team, login, membership.role) }, token, send)
}

/**
 * Someone outside the team, signed in as a guest of `board` when they're invited to it (spec 11),
 * else null. A guest is never an owner, and their addresses aren't kept: auto-connect is for members.
 */
async function guestSignIn(env: BordeauxEnv, team: Team, id: string, login: string, board: string | null | undefined): Promise<Who | null> {
  if (board === null || board === undefined) return null
  if (!(await directory(env, team).guest(board, id))) return null
  return { id, login, owner: false, guest: board }
}

/** A member, once their addresses are kept. */
async function linked<T extends { id: string; login: string; owner: boolean }>(env: BordeauxEnv, team: Team, who: T, token: string, send: Fetch): Promise<T> {
  await linkEmails(env, team, who, token, send)
  return who
}

/** The most pages of a person's addresses read: 1,000 addresses. */
const EMAIL_PAGES = 10

/**
 * Keeps the addresses GitHub verified for a member who just signed in, which auto-connect finds
 * them by (spec 10). It needs the App's "Email addresses" permission: without it, GitHub refuses,
 * and the addresses kept before stay. It never stops a sign-in.
 */
async function linkEmails(env: BordeauxEnv, team: Team, who: { id: string; login: string; owner: boolean }, token: string, send: Fetch): Promise<void> {
  const dir = directory(env, team)
  const person = { ...who, checkedAt: Date.now() }
  const verified = await verifiedEmails(send, token)
  // Read whole, the addresses replace what was kept; read in part or refused, the kept ones stay, as this sign-in found their person.
  await (verified ? dir.linkEmails(person, verified) : dir.checkedLink(person.id, person.owner, person.checkedAt)).catch((error) => console.error('[bordeaux] sign-in: addresses not kept:', (error as Error)?.message ?? error))
}

/** Every address GitHub verified for the token's person, or null when they couldn't all be read. */
async function verifiedEmails(send: Fetch, token: string): Promise<string[] | null> {
  try {
    // Every page, in at most 5 s, bodies included: the sign-in waits on it.
    const deadline = AbortSignal.timeout(5000)
    const verified: string[] = []
    for (let page = 1; page <= EMAIL_PAGES; page++) {
      const found = await github(send, `/user/emails?per_page=100&page=${page}`, token, deadline)
      if (!found.ok) return null
      const emails = (await found.json()) as { email?: unknown; verified?: unknown }[]
      if (!Array.isArray(emails)) return null
      verified.push(...emails.filter((email) => email?.verified === true && typeof email.email === 'string').map((email) => email.email as string))
      if (emails.length < 100) return verified
    }
    return null
  } catch (error) {
    console.error('[bordeaux] sign-in: no verified addresses read:', (error as Error)?.message ?? error)
    return null
  }
}

/** Org owners are board owners, and so is anyone BORDEAUX_OWNERS names (decided, Q2a). */
const ownerOf = (team: Team, login: string, role: string | undefined) => role === 'admin' || team.owners.includes(login.toLowerCase())

/**
 * A sign-in, renewed: checked against the org again when its last check is over 12 hours old. The
 * person's GitHub token isn't kept, so the board's App asks; a board with no App can't, and asks
 * the person to sign in again instead.
 */
export async function renewed(env: BordeauxEnv, team: Team, session: Session, send: Fetch): Promise<Session | Response> {
  const next = { ...session, expiresAt: Date.now() + REFRESH_TTL_MS }
  // A guest's sign-in lasts while their invitation does: asked on every renewal, as it's one read (spec 11).
  if (session.guest !== undefined) {
    if (!(await directory(env, team).guest(session.guest, session.id))) return oauthError(403, 'access_denied', `${session.login} is no longer a guest of this board`)
    return { ...next, owner: false, checkedAt: Date.now() }
  }
  if (Date.now() - session.checkedAt < RECHECK_MS) return next
  // A personal team's person stays its person: an uninstall closes the whole team instead.
  if (team.person !== undefined) return session.id === team.person ? { ...next, owner: true, checkedAt: Date.now() } : oauthError(403, 'access_denied', `${session.login} can't sign in to a personal board: only its owner can`)
  const org = team.org
  if (!org) return oauthError(500, 'server_error', 'this board has no GitHub org to check members against: set BORDEAUX_GITHUB_ORG')
  const membership = await membershipOf(env, team, org, session.login, send)
  if (membership === 'unknown') return oauthError(401, 'invalid_grant', "this board can't check you're still in its org without its GitHub App: run bdx login")
  if (membership === null) return oauthError(403, 'access_denied', `${session.login} isn't a member of ${org} on GitHub any more`)
  return { ...next, owner: ownerOf(team, session.login, membership.role), checkedAt: Date.now() }
}

/** A sign-in's tokens: a short access token made out to `audience` (the default board's when it's left out), and the refresh token that renews it. */
export async function tokensFor(env: BordeauxEnv, team: Team, session: Session, audience: string | undefined) {
  // A guest's sign-in is for their board alone (spec 11): left out, that's the audience.
  if (session.guest && audience === undefined) audience = boardUrl(team, session.guest)
  const { token, expiresAt, ttl } = await accessFor(env, team, session, audience, session.expiresAt)
  const refresh = await directory(env, team).startSession(session)
  return { access: token, expiresAt, ttl, refresh }
}

/** A person's access token alone, made out to `audience`, recording them as an owner (or not) until `ownerUntil`. */
export async function accessFor(env: BordeauxEnv, team: Team, person: Who, audience: string | undefined, ownerUntil: number) {
  const dir = directory(env, team)
  // A token for the MCP server lasts an hour: a client renews it, and it reaches every board (spec 10).
  const ttl = audience === mcpAudience(team) ? MCP_TTL : ACCESS_TTL
  const { token, expiresAt } = await dir.mint(personClaims(`user:${person.id}`, person.login, person.owner, person.guest), ttl, team.url, audience)
  await dir.setOwner(personId(person.id), person.owner, ownerUntil)
  return { token, expiresAt, ttl }
}

/** The board's tokens for a sign-in, as the token endpoint answers them. */
async function issue(env: BordeauxEnv, team: Team, session: Session, audience: string | undefined): Promise<Response> {
  const refused = guestTarget(team, session, audience)
  if (refused) return refused
  const { access, expiresAt, ttl, refresh } = await tokensFor(env, team, session, audience)
  return Response.json(
    {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ttl,
    expires_at: new Date(expiresAt).toISOString(),
    refresh_token: refresh,
    principal: personId(session.id),
    login: session.login,
    // A guest's sign-in names the board it's for (spec 11): `bdx` uses it when no board is named.
    ...(session.guest ? { guest: boardUrl(team, session.guest) } : {}),
    },
    { headers: { 'cache-control': 'no-store', ...CORS } },
  )
}

/** Why a guest's sign-in can't have a token for `audience`, or null: it's for their board alone (spec 11). */
function guestTarget(team: Team, session: Session, audience: string | undefined): Response | null {
  if (session.guest === undefined || audience === undefined) return null
  if (session.guest === '' ? audience === mcpAudience(team) : boardNamed(team, audience) === session.guest) return null
  return oauthError(400, 'invalid_target', `${session.login} is a guest of ${session.guest ? boardUrl(team, session.guest) : 'this team'}: sign-in reaches that board only`)
}

/** A token request's parameters: a form, as OAuth clients send them (RFC 6749), or JSON, as `bdx` does. */
async function paramsOf(request: Request): Promise<Record<string, string | undefined>> {
  if ((request.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded'))
    return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(await request.arrayBuffer().catch(() => new ArrayBuffer(0)))))
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  return Object.fromEntries(Object.entries(body ?? {}).filter(([, value]) => typeof value === 'string')) as Record<string, string>
}

export async function broker(request: Request, env: BordeauxEnv, team: Team, send: Fetch = fetch): Promise<Response> {
  const { pathname } = new URL(request.url)
  const mcp = await oauth(request, env, team)
  if (mcp) return mcp
  if (request.method !== 'POST') return oauthError(405, 'invalid_request', 'POST only')
  const clientId = env.GITHUB_CLIENT_ID
  if (pathname === '/auth/device') {
    if (!clientId) return oauthError(501, 'unsupported_grant_type', 'this board has no GitHub App to sign in with: set GITHUB_CLIENT_ID')
    const started = await send('https://github.com/login/device/code', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId }),
    })
    return Response.json(await started.json(), { status: started.status })
  }
  if (pathname !== '/auth/token') return oauthError(404, 'invalid_request', `no route ${pathname}`)

  const body = await paramsOf(request)
  // `audience` is bdx's; `resource` is RFC 8707's, which MCP's clients send.
  // An identity assertion checks its own resource, as RFC 8707 compares it (spec 10).
  if (body.grant_type === JWT_BEARER) return exchange(env, team, body, send)
  const audience = body.audience ?? body.resource
  if (audience !== undefined && !takesAudience(team, audience)) return oauthError(400, 'invalid_target', `audience: ${audience} isn't one of this deployment's boards, or its MCP server`)
  if (body.grant_type === 'authorization_code') {
    const session = await redeem(env, team, body)
    return session instanceof Response ? session : issue(env, team, session, mcpAudience(team))
  }
  if (body.grant_type === 'refresh_token') {
    if (!body.refresh_token) return oauthError(400, 'invalid_request', 'refresh_token is required')
    // An MCP client's sign-in renews only for that client, and only for the MCP server (spec 10): asked otherwise, it isn't spent.
    if (body.client_id !== undefined && audience !== undefined && audience !== mcpAudience(team)) return oauthError(400, 'invalid_target', `an MCP client's sign-in is for ${mcpAudience(team)} only`)
    const asked = audience === undefined ? undefined : askedBoard(team, audience)
    const session = await directory(env, team).takeSession(body.refresh_token, body.client_id, asked)
    if (session === 'other_client') return oauthError(400, 'invalid_grant', 'that refresh token was issued to another client')
    if (session === 'other_board') return oauthError(400, 'invalid_target', `audience: ${audience} isn't the board this guest was let in to`)
    if (!session) return oauthError(401, 'invalid_grant', 'that sign-in has ended: sign in again')
    const next = await renewed(env, team, session, send)
    // What a check found holds for the person's auto-connect too: a demoted owner stays demoted there, and one who left is unlinked.
    if (!(next instanceof Response) && next.checkedAt !== session.checkedAt) await directory(env, team).checkedLink(next.id, next.owner, next.checkedAt)
    if (next instanceof Response && next.status === 403) await directory(env, team).unlink(session.id)
    return next instanceof Response ? next : issue(env, team, next, session.client !== undefined ? mcpAudience(team) : audience)
  }
  if (body.grant_type !== DEVICE_GRANT) return oauthError(400, 'unsupported_grant_type', `grant_type: authorization_code, refresh_token, ${JWT_BEARER}, or ${DEVICE_GRANT}`)
  if (!clientId) return oauthError(501, 'unsupported_grant_type', 'this board has no GitHub App to sign in with: set GITHUB_CLIENT_ID')
  if (!body.device_code) return oauthError(400, 'invalid_request', 'device_code is required')

  const polled = await send('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, device_code: body.device_code, grant_type: DEVICE_GRANT }),
  })
  const answer = (await polled.json()) as { access_token?: string; error?: string; error_description?: string; interval?: number }
  // Still waiting on the person, too fast, expired, or refused: the client goes on as GitHub says.
  if (!answer.access_token) return oauthError(400, answer.error ?? 'invalid_grant', answer.error_description ?? 'GitHub gave no token', answer.interval ? { interval: answer.interval } : {})
  // The board they asked for: someone outside the team may be its guest (spec 11).
  const asked = audience === undefined ? null : askedBoard(team, audience)
  const who = await member(env, send, team, answer.access_token, asked)
  if (who instanceof Response) return who
  return issue(env, team, { ...who, checkedAt: Date.now(), expiresAt: Date.now() + REFRESH_TTL_MS }, audience)
}

/** The board an audience names, for a guest's sign-in: '' for the MCP server, null for none of the team's named boards. */
function askedBoard(team: Team, audience: string): string | null {
  return audience === mcpAudience(team) ? '' : (boardNamed(team, audience) ?? null)
}
