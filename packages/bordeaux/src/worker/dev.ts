// `POST /__dev/token` (BORDEAUX_DEV=1 only): a person token with no sign-in, for local
// development and tests.
import { directory, personId } from './auth.ts'
import { boardNamed, takesAudience } from './boards.ts'
import { boardUrl, mcpAudience } from './team.ts'
import type { BordeauxEnv } from './env.ts'
import type { Team } from './team.ts'

/** How long a dev sign-in lasts. */
const DEV_SESSION_MS = 24 * 3600 * 1000

export async function devSignIn(request: Request, env: BordeauxEnv, team: Team): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { id?: number | string; login?: string; ttl?: number; audience?: string; emails?: unknown; owner?: boolean; guest?: string }
  const id = String(body.id ?? 1)
  if (!/^\d+$/.test(id)) return Response.json({ error: { code: 'invalid_request', message: 'id: a GitHub user ID' } }, { status: 400 })
  if (body.audience !== undefined && !takesAudience(team, body.audience)) return Response.json({ error: { code: 'invalid_request', message: 'audience: one of this deployment\'s boards, or its MCP server' } }, { status: 400 })
  const login = body.login ?? `dev${id}`
  const owner = body.owner === true
  const dir = directory(env, team)
  // A guest of a named board (spec 11), as a sign-in from outside the team makes one: only one invited to it.
  const guest = typeof body.guest === 'string' ? body.guest.toLowerCase() : undefined
  if (guest !== undefined && !(await dir.guest(guest, id))) return Response.json({ error: { code: 'access_denied', message: `${login} isn't a guest of ${guest}` } }, { status: 403 })
  // '' is an MCP client's guest: of whichever boards they're invited to, through the MCP server.
  const home = guest === undefined ? undefined : guest === '' ? mcpAudience(team) : boardUrl(team, guest)
  if (home !== undefined && body.audience !== undefined && (guest === '' ? body.audience !== home : boardNamed(team, body.audience) !== guest)) return Response.json({ error: { code: 'invalid_request', message: `audience: a guest's token is for ${home}` } }, { status: 400 })
  const audience = body.audience ?? home
  const { token, expiresAt } = await dir.mint({ sub: `user:${id}`, login, ...(guest !== undefined ? { guest } : {}) }, Math.min(body.ttl ?? 3600, 12 * 3600), team.url, audience)
  // The addresses GitHub would have verified for them, which auto-connect finds them by (spec 10).
  if (Array.isArray(body.emails)) await dir.linkEmails({ id, login, owner, checkedAt: Date.now() }, body.emails.filter((email): email is string => typeof email === 'string'))
  // A board owner, as an org owner's sign-in records one.
  if (owner) await dir.setOwner(personId(id), true, Date.now() + DEV_SESSION_MS)
  const refresh = await dir.startSession({ id, login, owner, checkedAt: Date.now(), expiresAt: Date.now() + DEV_SESSION_MS, ...(guest !== undefined ? { guest } : {}) })
  return Response.json({ access_token: token, token_type: 'Bearer', expires_at: new Date(expiresAt).toISOString(), refresh_token: refresh, login })
}
