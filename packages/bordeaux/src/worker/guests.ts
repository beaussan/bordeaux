// Guests (spec 11): people outside the team's GitHub org, each let in to one named board. A guest
// is a person, so upstream's g1 (`all-users`, everything) names them as it names a member; what
// keeps them to reading, posting, reacting, and labeling is their invitation's `can`, which this
// Worker sends as `x-board-can` on every request a guest's token makes. That's the header upstream
// made for a proxy that holds the credential: board() can only narrow by it, and a guest's own
// x-board-can narrows it further, never wider.
import { compileAccess, parseCan, type Access } from '@vercel/board/access'
import { canText } from '../upstream/server/access.ts'
import { decodeJwt } from 'jose'
import { bearer, directory } from './auth.ts'
import type { Guest } from './directory.ts'
import type { BordeauxEnv } from './env.ts'
import type { Team } from './team.ts'

/** What a guest may do when their invitation doesn't say. */
export const GUEST_CAN = '*=read,post,react,label'

/** What a guest may never do, whatever their invitation says: run the board, or speak for a platform. */
const NEVER = ['all', 'manage', 'sync']

/** An invitation's `can`, checked: the text to keep, or why it can't be one. */
export function guestCan(text: string): { can: string } | { error: string } {
  let access: Access
  try {
    access = compileAccess(parseCan(text, 'can'))
  } catch (error) {
    return { error: (error as Error).message }
  }
  const given = Object.values(access.summary()).flat()
  // Widest first: `manage` brings `sync` with it, so name the one they asked for.
  const refused = NEVER.find((permission) => (given as string[]).includes(permission))
  if (refused) return { error: `a guest can't have ${refused}: give them read, post, react, or label` }
  return { can: canText(access) }
}

/** What a guest's token says: the board they were let in to ('' for any, an MCP token's), and their GitHub user ID. */
function guestOf(request: Request, team: Team): { board: string; id: string; iat?: number } | null {
  const credential = bearer(request)
  if (!credential) return null
  let claims: ReturnType<typeof decodeJwt>
  try {
    claims = decodeJwt(credential)
  } catch {
    return null
  }
  if (claims.iss !== team.url || typeof claims.guest !== 'string') return null
  const id = /^user:(\d+)$/.exec(claims.sub ?? '')?.[1]
  return id ? { board: claims.guest, id, iat: claims.iat } : null
}

/**
 * Whether a token predates the guest's last removal from the board: removal ends what they held,
 * so it stays ended when they're let in again. `iat` is in whole seconds, so a token from the
 * second they were removed in counts as before it.
 */
const predates = (iat: number | undefined, removed: number | null) => removed !== null && (iat === undefined || iat <= Math.floor(removed / 1000))

/** A guest's invitation to `board`, if they hold one and their token (issued at `iat`) is from since they were let in. */
export async function invitation(env: BordeauxEnv, team: Team, board: string, id: string, iat: number | undefined): Promise<Guest | null> {
  const { guest, removed } = await directory(env, team).standing(board, id)
  return guest && !predates(iat, removed) ? guest : null
}

const refused = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status })

/**
 * A request to the board `name` (null: the default board), as it goes to board(): a guest's with
 * their invitation's `can` as its x-board-can, anyone else's as it came, or the answer that refuses
 * it. Unverified, the token only narrows what it asks: board() verifies it after.
 */
export async function asGuest(request: Request, env: BordeauxEnv, team: Team, name: string | null): Promise<Request | Response> {
  const guest = guestOf(request, team)
  if (!guest) return request
  // Its audience keeps a guest's token to its board; a guest's token for no board, or another, goes nowhere.
  if (name === null || guest.board !== name) return refused(403, 'forbidden', 'a guest reaches only the board they were let in to')
  const invited = await invitation(env, team, name, guest.id, guest.iat)
  if (!invited) return refused(401, 'guest_removed', "you're no longer a guest of this board")
  let can = compileAccess(parseCan(invited.can))
  const sent = request.headers.get('x-board-can')
  if (sent !== null) {
    try {
      can = can.narrow(parseCan(sent))
    } catch (error) {
      return refused(400, 'invalid_scope', (error as Error).message)
    }
  }
  const headers = new Headers(request.headers)
  headers.set('x-board-can', canText(can))
  return new Request(request, { headers })
}

/**
 * What a scheduled send by `principal` may do on `board` now: a guest's (a person whose access was
 * narrowed, as a guest's always is) is capped by their invitation as it stands, and a schedule
 * made before their last removal ends, even once they're let in again. Anyone else's `access` is
 * unchanged.
 */
export async function scheduledAccess(env: BordeauxEnv, team: Team, board: string | null, schedule: { createdAt: string; as: { principal: { id: string; scope?: string } } }, access: Access | null): Promise<Access | null> {
  const { principal } = schedule.as
  const id = board !== null && access && principal.scope !== undefined ? /^bordeaux:user:(\d+)$/.exec(principal.id)?.[1] : undefined
  if (!id) return access
  const { guest, removed } = await directory(env, team).standing(board!, id)
  if (removed !== null && Date.parse(schedule.createdAt) <= removed) return null
  if (guest) return access!.narrow(parseCan(guest.can))
  return removed === null ? access : null
}
