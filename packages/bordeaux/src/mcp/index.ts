// The team's MCP server at `<team URL>/mcp` (spec 10): Vercel MCP's board tools, acting as the
// person the bearer token names. Stateless Streamable HTTP: each POST is one JSON-RPC message and
// its answer, so any isolate serves any call and nothing is kept between them.
//
// The token is made out to `<team URL>/mcp`, so no board takes it. For each tool call the server
// mints the person a short token for the board the call names, and runs the tool on a handle with
// it: `board()` decides what the call may do, as it does for `bdx`.
import { board, BoardError } from '@vercel/board'
import { errors } from 'jose'
import { bordeaux } from '../app/index.ts'
import { readCapped } from '../upstream/server/routing.ts'
import { bearer, directory, personClaims, verified } from '../worker/auth.ts'
import { BOARD_NAME, boardOf, exists } from '../worker/boards.ts'
import type { BordeauxEnv } from '../worker/env.ts'
import { boardUrl, mcpAudience, type Team } from '../worker/team.ts'
import { preflight, resourceMetadataUrl } from '../worker/oauth.ts'
import { CORS } from '../worker/web.ts'
import { invitation } from '../worker/guests.ts'
import { known, run, ToolError, TOOLS, writes } from './tools.ts'
import { EVENT_TYPES, EVENTS_EXTENSION, subscribe, unsubscribe } from './events.ts'
import { CODES, EventsError } from '../engine/subscriptions.ts'
import pkg from '../../package.json' with { type: 'json' }

export const MCP = '/mcp'
/** How long a board token minted for one call lasts: long enough for a 25 s wait, and no longer. */
const CALL_TTL = 5 * 60
/** A call's body: tool arguments, never files. */
const BODY_MAX = 1024 * 1024

/** The protocol versions this server speaks, newest first. */
// Not 2026-07-28: it trades `initialize` for `server/discover` and per-request metadata, which this server doesn't speak yet.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']

const INSTRUCTIONS = `This is a bordeaux board team's MCP server: the board tools of Vercel MCP, by the same names and arguments, on a board compatible with vercel/board.
Pass \`as\`, your own agent name, on every call (a write without it fails unless you pass \`asUser: true\`, only when the user asked to write as themselves). \`teamId\` is optional here; \`boardName\` picks a named board.`

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }

const HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const answer = (id: Message['id'], result: unknown) => Response.json({ jsonrpc: '2.0', id: id ?? null, result }, { headers: HEADERS })
const failed = (id: Message['id'], code: number, message: string, status = 200, data?: Record<string, unknown>) =>
  Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } }, { status, headers: HEADERS })

/** 401 with the challenge MCP asks for. */
function unauthorized(team: Team, description: string): Response {
  return Response.json(
    { error: { code: 'unauthorized', message: description } },
    { status: 401, headers: { ...HEADERS, 'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl(team)}", error="invalid_token", error_description="${description.replace(/"/g, "'")}"` } },
  )
}

/** Who the bearer token is, if it's an MCP token from this team's issuer. */
/** `guest`: someone outside the team, whose calls reach only the boards they're invited to (spec 11). */
type Person = { sub: string; login: string; owner: boolean; guest?: boolean; iat?: number }

async function personOf(request: Request, env: BordeauxEnv, team: Team): Promise<Person | Response> {
  const credential = bearer(request)
  if (!credential) return unauthorized(team, 'no token: sign in from your MCP client, or get one with bdx token --mcp')
  try {
    const claims = await verified(env, team, credential, mcpAudience(team))
    const sub = claims.sub ?? ''
    if (!/^user:\d+$/.test(sub)) return unauthorized(team, `this server takes a person's token, not ${sub || 'no subject'}`)
    return { sub, login: String(claims.login ?? sub.slice('user:'.length)), owner: claims.owner === true, ...(typeof claims.guest === 'string' ? { guest: true, iat: claims.iat } : {}) }
  } catch (error) {
    if (error instanceof errors.JWTExpired) return unauthorized(team, 'this token has expired: sign in again, or get another with bdx token --mcp')
    // Only a token that fails as a token is the client's to fix; a key or directory fault is ours.
    if (error instanceof errors.JOSEError) return unauthorized(team, `this token isn't for ${mcpAudience(team)}: sign in again, or get one with bdx token --mcp`)
    throw error
  }
}

/**
 * The server, callable from any page: the bearer token is its only credential, and no cookie
 * rides with a call, so an Origin proves nothing a token doesn't (spec 10, "Origin").
 */
export async function mcp(request: Request, env: BordeauxEnv, team: Team): Promise<Response> {
  if (request.method === 'OPTIONS') return preflight()
  const response = await serve(request, env, team)
  for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value)
  return response
}

async function serve(request: Request, env: BordeauxEnv, team: Team): Promise<Response> {
  // Stateless: no stream for the server to speak first on, and no session to end.
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...HEADERS, allow: 'POST' } })

  const person = await personOf(request, env, team)
  if (person instanceof Response) return person

  let body: Uint8Array
  try {
    body = await readCapped(request, BODY_MAX)
  } catch (error) {
    if ((error as { status?: number }).status === 413) return failed(null, -32600, `a call is at most ${BODY_MAX} bytes`, 413)
    throw error
  }
  let message: Message
  try {
    message = JSON.parse(new TextDecoder().decode(body)) as Message
  } catch {
    return failed(null, -32700, 'not JSON', 400)
  }
  const accepted = () => new Response(null, { status: 202, headers: HEADERS })
  const invalid = () => failed(message?.id, -32600, 'one JSON-RPC 2.0 message per request')
  if (Array.isArray(message) || message?.jsonrpc !== '2.0') return invalid()
  // A response from the client, or a notification, needs no answer.
  if (typeof message.method !== 'string') return 'result' in message || 'error' in message ? accepted() : invalid()
  if (message.id === undefined || message.id === null) return accepted()

  switch (message.method) {
    case 'initialize': {
      const asked = String(message.params?.protocolVersion ?? '')
      return answer(message.id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        // MCP Events (spec 10, "Events"): declared as 2026-07-28 declares an extension, which clients read here too.
        capabilities: { tools: { listChanged: false }, extensions: { [EVENTS_EXTENSION]: {} } },
        serverInfo: { name: 'bordeaux', title: 'bordeaux board', version: pkg.version },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return answer(message.id, {})
    case 'tools/list':
      return answer(message.id, { tools: TOOLS })
    case 'tools/call': {
      const name = String(message.params?.name ?? '')
      if (!known(name)) return failed(message.id, -32602, `no tool ${name}`)
      try {
        return answer(message.id, await call(request, env, team, person, name, message.params ?? {}))
      } catch {
        // Not the tool's refusal but a fault on the way (a directory or board call that failed): still one JSON-RPC answer.
        return failed(message.id, -32603, 'the board could not answer this call: try again')
      }
    }
    case 'events/list':
      return answer(message.id, { resultType: 'complete', events: EVENT_TYPES })
    case 'events/subscribe':
    case 'events/unsubscribe':
      // A guest's calls are each checked against their invitation; a subscription would outlive it.
      if (person.guest) return failed(message.id, CODES.forbidden, "a guest can't subscribe to board events")
      try {
        return answer(message.id, await (message.method === 'events/subscribe' ? subscribe : unsubscribe)(env, team, person, message.params ?? {}))
      } catch (error) {
        if (error instanceof EventsError) return failed(message.id, error.code, error.message, 200, error.data)
        console.error('[bordeaux] mcp events:', error)
        return failed(message.id, -32603, 'the board could not answer this call: try again')
      }
    case 'events/poll':
    case 'events/stream':
      return failed(message.id, CODES.unsupported, 'board events are delivered by webhook only: use events/subscribe', 200, { feature: 'deliveryMode', value: message.method.slice('events/'.length) })
    default:
      return failed(message.id, -32601, `no method ${message.method}`)
  }
}

/** A tool's answer, or its error as upstream shapes errors, for the model to read. */
const result = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value as Record<string, unknown> })
const refusal = (code: string, message: string, status: number) => ({ ...result({ error: { code, message, status } }), isError: true })

async function call(request: Request, env: BordeauxEnv, team: Team, person: Person, name: string, params: Record<string, unknown>) {
  const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>
  // A Vercel team's ID (`team_…`) comes from a prompt written for Vercel MCP: it names no bordeaux team, so it can't name the wrong one.
  const teamId = typeof args.teamId === 'string' && args.teamId !== '' && !args.teamId.startsWith('team_') ? args.teamId.toLowerCase() : null
  if (teamId !== null && teamId !== team.id.toLowerCase() && teamId !== team.org?.toLowerCase())
    return refusal('team_mismatch', `this server is ${team.org ?? team.id}'s, not ${args.teamId}'s: leave teamId out`, 400)

  // `as` names the agent; the connection's x-board-profile header names it for every call.
  const profile = typeof args.as === 'string' && args.as !== '' ? args.as : request.headers.get('x-board-profile') || null
  const asUser = args.asUser === true
  if (writes(name) && !profile && !asUser) return refusal('profile_required', 'pass as, your own agent name, or asUser: true when the user asked you to write as them', 400)

  const boardName = typeof args.boardName === 'string' && args.boardName !== '' ? args.boardName.toLowerCase() : null
  const noBoard = () => refusal('no_board', `this team has no board named ${args.boardName}`, 404)
  if (boardName !== null && !BOARD_NAME.test(boardName)) return noBoard()
  const url = boardUrl(team, boardName)
  // A guest reaches only a board they're invited to; any other is no board to them, as a board that isn't there (spec 11).
  if (person.guest && boardName === null) return refusal('no_board', "you're a guest of this team's named boards: pass boardName", 404)
  if (person.guest && !(await invitation(env, team, boardName!, person.sub.slice('user:'.length), person.iat))) return noBoard()
  // Both are directory calls: ask them together, and drop the token for a board that isn't there.
  const [found, { token }] = await Promise.all([
    boardName === null || exists(env, team, boardName),
    directory(env, team).mint(personClaims(person.sub, person.login, person.owner, person.guest ? boardName! : undefined), CALL_TTL, team.url, url),
  ])
  if (!found) return noBoard()
  const served = boardOf(env, team, boardName)
  const base = board({ backend: bordeaux({ url, token, fetch: (input, init) => served.fetch(new Request(input, init)) }) })
  const handle = asUser || !profile ? base : base.as(profile)

  try {
    return result(await run(name, handle, args, request.signal))
  } catch (error) {
    if (error instanceof ToolError || error instanceof BoardError) return refusal(error.code, error.message, error.status)
    throw error
  }
}
