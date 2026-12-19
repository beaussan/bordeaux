// Admin routes beside the protocol (spec 07): service tokens for now. Who may use them is decided
// by board() itself: the request's own credential, asked `GET /me`, must manage every channel.
import { retried } from '../engine/reload.ts'
import type { Me } from '@vercel/board'
import { directory, personId } from './auth.ts'
import { BOARD_NAME, boardUrl, forget, syncOf } from './boards.ts'
import { boardKey } from './backend.ts'
import type { Envelope } from '../engine/do.ts'
import type { BordeauxEnv } from './env.ts'
import { checkSync, checkTeamSync } from './health.ts'
import { syncRedirect, teamSyncOf, type TeamSync } from './config.ts'
import { REASON_MAX, type Redacted } from '../engine/redact.ts'
import { ChannelPath } from '../upstream/contract/schemas.ts'
import { forgetHost, teamAgain, type Team } from './team.ts'
import { CLAUDE_ISSUER } from './assertion.ts'
import { GUEST_CAN, guestCan } from './guests.ts'

/** The longest a service token lasts (spec 03). */
const SERVICE_TTL_MAX = 90 * 24 * 3600
const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/

const error = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status })

/** The caller, as the default board verified it; else the response to send. */
async function caller(request: Request, me: (request: Request) => Promise<Response>): Promise<Me | Response> {
  const answer = await me(request)
  if (!answer.ok) return answer
  return (await answer.json()) as Me
}

const manages = (found: Me) => (found.can['*'] ?? []).includes('manage')

export async function admin(request: Request, env: BordeauxEnv, team: Team, me: (request: Request) => Promise<Response>): Promise<Response> {
  const { pathname } = new URL(request.url)
  const who = await caller(request, me)
  if (who instanceof Response) return who
  const dir = directory(env, team)

  // The team's boards: anyone the default board lets in lists and makes them, as on Vercel (`ensure`);
  // deleting one takes manage at * there. A deleted board's Durable Object keeps what it had.
  if (pathname === '/admin/boards' && request.method === 'GET') return Response.json({ boards: [{ name: null, url: boardUrl(team, null) }, ...(await dir.boards()).map((found) => ({ ...found, url: boardUrl(team, found.name) }))] })
  if (pathname === '/admin/boards' && request.method === 'POST') {
    const { name } = (await request.json().catch(() => ({}))) as { name?: string }
    if (!name || !BOARD_NAME.test(name)) return error(400, 'invalid_request', 'name: 1 to 64 letters, numbers, and ._-, other than default')
    const created = await dir.createBoard(name.toLowerCase(), who.principal, team.limits?.boards)
    if (created === 'full') return error(403, 'limit_boards', `this team has its ${team.limits!.boards} named boards: delete one first (bdx boards rm)`)
    return Response.json({ board: { name: name.toLowerCase(), url: boardUrl(team, name) }, created }, { status: created ? 201 : 200 })
  }
  const deleting = /^\/admin\/boards\/([^/]+)$/.exec(pathname)
  if (deleting && request.method === 'DELETE') {
    if (!manages(who)) return error(403, 'forbidden', "this token can't delete boards: it needs manage at *")
    const deleted = await dir.deleteBoard(deleting[1]!.toLowerCase())
    forget(team, deleting[1]!)
    return Response.json({ deleted })
  }

  if (pathname === '/admin/sync' || pathname === '/admin/sync/link') return sync(request, env, team, who)

  if (!manages(who)) return error(403, 'forbidden', "this token can't manage tokens: it needs manage at *")

  // `?board=<name>` names the board a route is about: the default board without it.
  const name = new URL(request.url).searchParams.get('board')
  const named = async () => {
    if (name !== null && (!BOARD_NAME.test(name) || !(await dir.hasBoard(name.toLowerCase())))) return error(404, 'no_board', `this team has no board named ${name}`)
    return retried(() => env.BOARD.get(env.BOARD.idFromName(boardKey(team.id, name))))
  }

  // A named board's guests (spec 11, `bdx guests`): people outside the team, let in to it alone.
  if (pathname === '/admin/guests' || pathname.startsWith('/admin/guests/')) {
    if (name === null) return error(400, 'invalid_request', "board: the default board takes no guests, only a named board does (bdx guests --name <board>)")
    const board = name.toLowerCase()
    if (!BOARD_NAME.test(board) || !(await dir.hasBoard(board))) return error(404, 'no_board', `this team has no board named ${name}`)
    if (pathname === '/admin/guests' && request.method === 'GET') return Response.json({ board, guests: await dir.guests(board) })
    if (pathname === '/admin/guests' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { id?: unknown; login?: unknown; can?: unknown }
      const id = typeof body.id === 'number' || typeof body.id === 'string' ? String(body.id) : ''
      if (!/^\d{1,20}$/.test(id) || typeof body.login !== 'string' || !/^[a-z0-9-]{1,39}$/i.test(body.login)) return error(400, 'invalid_request', 'id and login: the GitHub user to let in, as bdx guests add <login> sends them')
      const can = guestCan(typeof body.can === 'string' ? body.can : GUEST_CAN)
      if ('error' in can) return error(400, 'invalid_request', `can: ${can.error}`)
      const done = await dir.addGuest({ board, id, login: body.login, can: can.can, by: who.principal }, team.limits?.guests)
      if (done === 'full') return error(403, 'limit_guests', `${board} has its ${team.limits!.guests} guests: remove one first (bdx guests rm)`)
      return Response.json({ board, ...done }, { status: done.added ? 201 : 200 })
    }
    const removing = /^\/admin\/guests\/(\d{1,20})$/.exec(pathname)
    if (removing && request.method === 'DELETE') {
      // What they had scheduled would send as any person: it ends with their invitation. Ended
      // first, while they're still invited, so a failure leaves the removal for a retry to finish;
      // and again after, for what they scheduled in between.
      const id = removing[1]!
      if (!(await dir.guest(board, id))) return Response.json({ board, removed: false, schedules_ended: 0 })
      const stub = await named()
      if (stub instanceof Response) return stub
      const ended = await stub.guestRemoved(personId(id))
      const removed = await dir.removeGuest(board, id)
      return Response.json({ board, removed, schedules_ended: ended + (await stub.guestRemoved(personId(id))) })
    }
    return error(404, 'not_found', `no route ${request.method} ${pathname}`)
  }

  // How a board stands (spec 08, "Health"): its queues, dead letters, failures, and timers, and
  // for the default board whether its sync reaches each platform: a deployment's own, signed in,
  // or a hosted team's, each link asked of its platform.
  if (pathname === '/admin/health' && request.method === 'GET') {
    const stub = await named()
    if (stub instanceof Response) return stub
    // The default board's sync is checked by the team's links as they are now, not as this isolate kept them.
    const now = name === null ? await teamAgain(env, team) : team
    if (now instanceof Response) return now
    const [health, sync] = await Promise.all([stub.health(), name !== null ? Promise.resolve([]) : now.sync ? checkTeamSync(env, now) : checkSync(env)])
    return Response.json({ board: name?.toLowerCase() ?? null, ...health, worker: env.CF_VERSION_METADATA?.id ?? null, sync })
  }

  // What a board's queues gave up on (spec 07, `bdx dead-letters`), and putting one back.
  if (pathname === '/admin/dead-letters' && request.method === 'GET') {
    const stub = await named()
    if (stub instanceof Response) return stub
    return Response.json({ dead: await stub.deadLetters() })
  }
  const retrying = /^\/admin\/dead-letters\/([^/]+)\/retry$/.exec(pathname)
  if (retrying && request.method === 'POST') {
    const stub = await named()
    if (stub instanceof Response) return stub
    const id = decodeURIComponent(retrying[1]!)
    return (await stub.replayDead(id)) ? Response.json({ retried: id }) : error(404, 'not_found', `no dead letter ${id} on this board: bdx dead-letters lists them`)
  }

  // What `bdx doctor` can't see from outside (spec 07): the bindings this deployment has, and the
  // URL it thinks it's at.
  if (pathname === '/admin/doctor' && request.method === 'GET') {
    const doctor: Doctor = {
      url: team.url,
      version: env.CF_VERSION_METADATA?.id ?? null,
      bindings: { board: true, directory: true, tail: env.TAIL !== undefined, files: env.FILES !== undefined, assets: env.ASSETS !== undefined, versionMetadata: env.CF_VERSION_METADATA !== undefined },
      dev: env.BORDEAUX_DEV === '1',
    }
    return Response.json(doctor)
  }

  // Redaction (spec 02, Δ decided Q9; `bdx redact`): scrubs a message that leaked a secret.
  const redacting = /^\/admin\/messages\/([^/]+)\/redact$/.exec(pathname)
  if (redacting && request.method === 'POST') {
    const stub = await named()
    if (stub instanceof Response) return stub
    const { reason, everywhere } = (await request.json().catch(() => ({}))) as { reason?: unknown; everywhere?: unknown }
    if (typeof reason !== 'string' || reason.trim().length === 0 || reason.length > REASON_MAX) return error(400, 'invalid_request', `reason: why it's redacted, 1 to ${REASON_MAX} characters`)
    const answer = (await stub.redact({ actor: who.actor, principal: who.principal, profile: who.profile }, decodeURIComponent(redacting[1]!), reason.trim())) as Envelope
    if (!answer.ok) return error(answer.error.status, answer.error.code, answer.error.message)
    const redacted = answer.value as Redacted
    // The TailDO keeps the newest events and what it read: it forgets them, as the board did.
    if (env.TAIL) await retried(() => env.TAIL!.get(env.TAIL!.idFromName(boardKey(team.id, name)))).forget().catch((thrown: unknown) => console.error('[bordeaux] redact: the TailDO did not forget:', (thrown as Error)?.message ?? thrown))
    return Response.json({ board: name?.toLowerCase() ?? null, redacted, ...(everywhere === true ? { everywhere: await deleteOrigin(env, team, name, redacted) } : {}) })
  }
  if (pathname === '/admin/redactions' && request.method === 'GET') {
    const stub = await named()
    if (stub instanceof Response) return stub
    return Response.json({ redactions: await stub.redactions() })
  }

  // Retention now (spec 02; `bdx gc`): the Worker's daily cron runs it on every board.
  if (pathname === '/admin/gc' && request.method === 'POST') {
    const stub = await named()
    if (stub instanceof Response) return stub
    return Response.json({ board: name?.toLowerCase() ?? null, collected: await stub.gc() })
  }

  // A board's whole log, out and in (spec 07).
  if (pathname === '/admin/export' || pathname === '/admin/import') {
    const stub = await named()
    if (stub instanceof Response) return stub
    if (pathname === '/admin/export' && request.method === 'GET') {
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder()
          for (let after: { session: string; index: number } | null = null; ; ) {
            const page: { lines: string[]; next: { session: string; index: number } | null } = await stub.exportPage(after)
            for (const line of page.lines) controller.enqueue(encoder.encode(`${line}\n`))
            if (page.next === null) break
            after = page.next
          }
          controller.close()
        },
      })
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } })
    }
    if (pathname === '/admin/import' && request.method === 'POST') {
      const answer = (await stub.importLines((await request.text()).split('\n'))) as Envelope
      return answer.ok ? Response.json(answer.value) : error(answer.error.status, answer.error.code, answer.error.message)
    }
  }
  if (pathname === '/admin/tokens' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { service?: string; env?: string; ttl?: number; board?: string }
    if (body.board !== undefined && (!BOARD_NAME.test(body.board) || !(await dir.hasBoard(body.board.toLowerCase())))) return error(404, 'no_board', `this team has no board named ${body.board}`)
    if (!body.service || !NAME.test(body.service)) return error(400, 'invalid_request', 'service: lowercase letters, numbers, and -')
    const environment = body.env ?? 'production'
    if (!NAME.test(environment)) return error(400, 'invalid_request', 'env: lowercase letters, numbers, and -')
    const ttl = Math.min(body.ttl ?? SERVICE_TTL_MAX, SERVICE_TTL_MAX)
    const sub = `service:${body.service}:${environment}`
    // Made out to one board: the default one unless it names another.
    const minted = await dir.mint({ sub }, ttl, team.url, boardUrl(team, body.board ?? null))
    await dir.recordToken({ jti: minted.jti, sub, by: who.principal, expiresAt: minted.expiresAt })
    return Response.json({ token: minted.token, jti: minted.jti, sub, expires_at: new Date(minted.expiresAt).toISOString() }, { status: 201 })
  }
  if (pathname === '/admin/tokens' && request.method === 'GET') return Response.json({ tokens: await dir.tokens() })

  // Auto-connect (spec 10): the Claude organizations whose members' assertions the team takes.
  if (pathname === '/admin/trusted-issuers') {
    if (request.method === 'GET') return Response.json({ issuers: await dir.issuers() })
    // An issuer lets people in, so only the team's owners change them: no service token, whatever it manages.
    if (!(await dir.isOwner(who.principal))) return error(403, 'forbidden', "only the team's owners change who auto-connects")
    const issuer = request.method === 'DELETE' ? new URL(request.url).searchParams.get('issuer') : ((await request.json().catch(() => null)) as { issuer?: unknown } | null)?.issuer
    if (typeof issuer !== 'string' || !CLAUDE_ISSUER.test(issuer)) return error(400, 'invalid_request', "issuer: a Claude organization's issuer URL, https://identity.anthropic.com/issuers/<id>, from its auto-connect setup")
    if (request.method === 'POST') return Response.json({ issuer, added: await dir.addIssuer(issuer, who.principal) })
    if (request.method === 'DELETE') return Response.json({ issuer, removed: await dir.removeIssuer(issuer) })
  }
  const revoking = /^\/admin\/tokens\/([0-9a-f-]{36})$/.exec(pathname)
  if (revoking && request.method === 'DELETE') return Response.json({ revoked: await dir.revokeToken(revoking[1]!) })
  return error(404, 'not_found', `no route ${request.method} ${pathname}`)
}


/**
 * A hosted team's sync, as rows (spec 09, "Sync, later"): `GET` lists them, `POST` maps a
 * platform's repo or team to a board channel, `DELETE ?provider=&external=` stops it, and
 * `POST /admin/sync/link` is where an owner links the team to a platform. Anyone the default
 * board lets in reads them; only the team's owners, as their last sign-in found them, change
 * them: no service token, whatever it manages.
 */
async function sync(request: Request, env: BordeauxEnv, team: Team, who: Me): Promise<Response> {
  if (!env.BORDEAUX_HOSTED_URL) return error(404, 'not_found', "a self-hosted board's sync is its code: configure({ sync }) (docs/sync.md)")
  const { pathname } = new URL(request.url)
  const dir = directory(env, team)
  const providers = teamSyncOf(env)
  // A link is made on whichever isolate took the install or the OAuth callback, so what shows or
  // checks the team's links reads the team again, not as this isolate kept it.
  const again = async () => {
    const now = await teamAgain(env, team)
    if (now instanceof Response) return now
    team = now
  }
  const linked = (provider: string) => team.sync?.links[provider] !== undefined
  // A platform linked by OAuth gets an install URL for owners only, each with a ticket of its own.
  // A link whose refresh token the platform refused says so: it syncs nothing until linked again.
  const status = (refused: Record<string, string>) =>
    Object.entries(providers).map(([provider, built]) => ({ provider, linked: linked(provider), ...(built.install ? { install: built.install } : {}), ...(linked(provider) && refused[provider] ? { refused: refused[provider] } : {}) }))
  if (pathname === '/admin/sync' && request.method === 'GET') {
    const gone = await again()
    if (gone) return gone
    const [rows, refused] = await Promise.all([dir.syncRows(), dir.syncRefused()])
    return Response.json({ sync: rows, providers: status(refused) })
  }
  if (!(await dir.isOwner(who.principal))) return error(403, 'forbidden', "only the team's owners change its sync")
  if (request.method === 'POST') {
    const gone = await again()
    if (gone) return gone
  }
  /** Where an owner links the team to `provider`: the sync App's install page, or the platform's OAuth page with a ticket. */
  const install = async (provider: string, built: TeamSync) => {
    if (!built.oauth) return built.install ?? null
    const ticket = await dir.syncTicket(provider, who.principal)
    return built.oauth.authorize(`${team.id}.${ticket}`, syncRedirect(env, provider))
  }
  const unknown = () => error(400, 'invalid_request', Object.keys(providers).length > 0 ? `provider: one of ${Object.keys(providers).join(', ')}` : 'this deployment syncs nothing yet')
  if (pathname === '/admin/sync/link' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { provider?: unknown }
    const provider = typeof body.provider === 'string' ? body.provider : ''
    const built = providers[provider]
    if (!built) return unknown()
    return Response.json({ linked: linked(provider), install: await install(provider, built) })
  }
  // What's kept of the team in this isolate goes, so its board() is built from the new rows.
  const changed = () => forgetHost(new URL(team.url).host)
  if (pathname === '/admin/sync' && request.method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { provider?: unknown; external?: unknown; channel?: unknown; direction?: unknown }
    const provider = typeof body.provider === 'string' ? body.provider : ''
    const built = providers[provider]
    if (!built) return unknown()
    if (typeof body.external !== 'string' || body.external.length === 0) return error(400, 'invalid_request', `external: what to sync on ${provider}`)
    const refused = built.refuse(body.external, team.org)
    if (refused) return error(400, 'invalid_request', refused)
    // A linked team's link is asked whether it can see the row's repo or channel; an unlinked one can't be yet.
    const link = team.sync?.links[provider]
    const unseen = link !== undefined && built.unseen ? await built.unseen(body.external, link, () => dir.syncToken(provider, link)).catch(() => null) : null
    if (unseen) return error(400, 'invalid_request', unseen)
    // A board channel as upstream names one, or every import into it would fail.
    if (typeof body.channel !== 'string' || !ChannelPath.safeParse(body.channel).success) return error(400, 'invalid_request', 'channel: a board channel, lowercase letters, numbers, _ and -, in segments joined by /')
    const direction = body.direction ?? 'into'
    if (direction !== 'into' && direction !== 'mirror') return error(400, 'invalid_request', 'direction: into or mirror')
    const created = await dir.addSync({ provider, external: body.external, channel: body.channel, direction, by: who.principal })
    changed()
    return Response.json({ created, linked: linked(provider), ...(linked(provider) ? {} : { install: await install(provider, built) }) }, { status: created ? 201 : 200 })
  }
  if (pathname === '/admin/sync' && request.method === 'DELETE') {
    const query = new URL(request.url).searchParams
    const removed = await dir.removeSync(query.get('provider') ?? '', query.get('external') ?? '')
    changed()
    return Response.json({ removed })
  }
  return error(404, 'not_found', `no route ${request.method} ${pathname}`)
}

/** What `GET /admin/doctor` answers. */
export type Doctor = {
  url: string
  version: string | null
  bindings: { board: boolean; directory: boolean; tail: boolean; files: boolean; assets: boolean; versionMetadata: boolean }
  /** Whether `POST /__dev/token` mints tokens with no sign-in. */
  dev: boolean
}

/** What `--everywhere` did on the platform a redacted message came from. */
export type Everywhere = { deleted: boolean; target: string | null; error?: string }

/**
 * Deletes a redacted message where it came from, through its sync's provider (`--everywhere`).
 * Upstream's sync already deletes the copies the board made on each platform when the message is
 * deleted; it never deletes the original a platform sent, so this tries. A platform may refuse:
 * a Slack app deletes only its own messages (`cant_delete_message`), and the answer says so.
 */
async function deleteOrigin(env: BordeauxEnv, team: Team, name: string | null, redacted: Redacted): Promise<Everywhere> {
  const { origin, importedBy } = redacted
  if (!origin) return { deleted: false, target: null, error: 'it was written on the board, so there is no original elsewhere' }
  const thread = origin.subthread ?? origin.thread
  if (importedBy) return { deleted: false, target: thread, error: `a sync elsewhere (${importedBy}) brought it here: delete it there` }
  const key = thread.slice(0, thread.indexOf(':'))
  // The default board's sync: a hosted team's is built from its rows, as its board() is.
  const provider = name === null ? (syncOf(env, team)[key] as { delete?: (thread: string, message: string) => Promise<void> } | undefined) : undefined
  if (!provider?.delete) return { deleted: false, target: thread, error: `this board has no ${key} sync that deletes` }
  try {
    await provider.delete(thread.slice(key.length + 1), origin.message)
    return { deleted: true, target: thread }
  } catch (thrown) {
    return { deleted: false, target: thread, error: (((thrown as Error)?.message || String(thrown)) || 'failed').slice(0, 300) }
  }
}
