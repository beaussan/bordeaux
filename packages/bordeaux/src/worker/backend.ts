// `durable()`: bordeaux's Backend for upstream's board(). Each protocol method runs in the board's
// Durable Object; `discovery` and `me` need nothing the board keeps, so the Worker answers them.
import { retried } from '../engine/reload.ts'
import { HttpError, type Backend, type BoardBinding, type Caller, type Discovery, type Me, type Protocol } from '@vercel/board'
import { decidedAt, identityOf, toWire } from '../engine/identity.ts'
import { actorAbove } from '../upstream/contract/profiles.ts'
import type { Envelope } from '../engine/do.ts'
import type { BordeauxEnv } from './env.ts'
import { directory } from './auth.ts'
import { createTrust } from './trust.ts'
import { Lru } from './lru.ts'
import { boardUrl, type Team } from './team.ts'

type In<M extends keyof Protocol> = Protocol[M]['input']

/** Which code is calling a board's DO: it reloads when this is newer than its own. */
export const callerVersion = (env: BordeauxEnv) => (env.CF_VERSION_METADATA ? { id: env.CF_VERSION_METADATA.id, timestamp: env.CF_VERSION_METADATA.timestamp } : undefined)

/** The upstream version bordeaux speaks the protocol of (spec 00). */
export const UPSTREAM_VERSION = '0.86.0'

/** Every protocol method, as upstream's src/api/protocol.ts lists them at the pinned commit. */
const METHODS = 'discovery me inboxItems inboxEvents addInboxItem removeInboxItem markInboxItem snoozeInboxItem follow unfollow follows channels createChannel renameChannel actors channelMessages threads message post posted edit delete react label schedule schedules cancelSchedule createSync syncs removeSync tasks createTask createTasks createdTasks claimReadyTask claimTask renewTask releaseTask completeTask failTask blockTask unblockTask reopenTask assignTask setTaskNeeds cancelTask grants createGrant createGrants updateGrant explain revokeGrant schemas schema createSchema upload attachment uploadStart uploadFinish watchers register matches ack events typing listTyping readSource joinSource synced linked syncImport syncReceipt syncThread syncFind syncCopies inboxPush inboxNext inboxAck inbox'.split(' ')

/** What a board here answers a managed sync's routes: it runs none, and Vercel's board does (upstream a2.ts `noManagedSync`). */
const noManagedSync = () => new HttpError(501, 'no_managed_sync', "this board runs no syncs of its own: Vercel's board does, and a bordeaux board syncs what its deployment's configure() names, or a hosted team's bdx sync rows")

/** Each board's binding, once board() has bound it in this isolate: what a schedule's send posts through. */
const bindings = new Lru<string, BoardBinding>(500)
export const bindingOf = (team: string, name: string | null) => bindings.get(boardKey(team, name)) ?? null

/** The Durable Object a board lives in: `<team id>/<board>`, the default board's name `default`. */
export const boardKey = (team: string, name: string | null) => `${team}/${(name ?? 'default').toLowerCase()}`

/**
 * The Backend for one board. `current` is the team as the latest request found it: its ID and URL
 * never change, but its record can (its limits, its org's login), and every call to the board's
 * DO carries the record as it is now.
 */
export function durable(env: BordeauxEnv, current: () => Team, name: string | null = null): Backend {
  const team = current()
  let binding: BoardBinding | null = null
  const url = boardUrl(team, name)
  // A board's DO resets when a newer version calls it: what was queued there is sent again.
  const board = retried(() => env.BOARD.get(env.BOARD.idFromName(boardKey(team.id, name))))
  const stub = () => board
  // Which code is calling: the board's DO reloads when this is newer than its own.
  const version = callerVersion(env)

  const discovery = async (): Promise<Discovery> => ({
    version: UPSTREAM_VERSION,
    url,
    audience: url,
    team_id: null,
    // No Vercel project: clients send the token they have rather than mint one through Vercel.
    project_id: null,
    sync: await syncEntries(),
  })

  /**
   * The sync entries discovery lists: this board's own sync's, then those of the syncs registered
   * here that may still sync. A key its own sync has is its own (upstream `syncEntries`).
   */
  async function syncEntries(): Promise<Discovery['sync']> {
    const found = new Map<string, { key: string; platform: string }>()
    for (const { key, platform } of binding?.sync ?? []) found.set(key, { key, platform })
    for (const { principal, sync } of await stub().registeredSync()) {
      // Worked out again from its facts, as the board judges any principal it stored.
      if (!(await binding?.accessNow(principal as Parameters<BoardBinding['accessNow']>[0]))?.anywhere('sync')) continue
      for (const { key, platform } of sync) if (!found.has(key)) found.set(key, { key, platform })
    }
    return [...found.values()]
  }

  const me = async (caller: Caller): Promise<Me> => {
    const { principal, author, actor } = identityOf(caller)
    // A profile under another that sends no avatar shows the nearest one above it, as its writes do: one DO call, for such a profile only.
    const inherits = actor.avatar === null && actorAbove(actor.id) !== null
    return {
      actor: actor.id,
      principal: principal.id,
      kind: actor.kind,
      handle: actor.handle,
      name: actor.name,
      // A board still on an older version has no such call: it shows the profile's own, none, until it reloads.
      avatar: inherits ? await stub().avatarAbove(actor.id, version).catch(() => actor.avatar) : actor.avatar,
      profile: author.profile,
      ...(actor.via ? { via: { ...actor.via } } : {}),
      expiresAt: principal.expiresAt?.toISOString() ?? null,
      can: principal.access.summary(),
    }
  }

  // A wait on the feed goes to the board's TailDO, where every tail's wait is: the board's DO
  // serves it one follower, not one feed per tail (spec 08). A page that doesn't wait stays here.
  const tailStub = env.TAIL ? retried(() => env.TAIL!.get(env.TAIL!.idFromName(boardKey(team.id, name)))) : null
  const tail = () => tailStub!
  const events = async (caller: Caller, input: unknown) => {
    const query = input as { wait?: number; last?: number }
    if (!env.TAIL || !query.wait || query.wait <= 0 || query.last !== undefined) return remote('events')(caller, input)
    const answer = (await tail().events(toWire(caller), input as never, name, version, current())) as Envelope
    if (!answer.ok) throw new HttpError(answer.error.status, answer.error.code, answer.error.message, answer.error.hint !== undefined ? { hint: answer.error.hint } : {})
    return answer.value
  }

  const remote = (method: string) => async (caller: Caller, input: unknown) => {
    const answer = (await stub().call(method, toWire(caller), input, name, version, current())) as Envelope
    if (!answer.ok) throw new HttpError(answer.error.status, answer.error.code, answer.error.message, answer.error.hint !== undefined ? { hint: answer.error.hint } : {})
    return answer.value
  }

  const trust = createTrust({
    board: stub,
    binding: () => {
      if (!binding) throw new Error("durable: this backend isn't serving a board yet")
      return binding
    },
    issuer: team.url,
    // A person whose last sign-in found them an owner of the GitHub org, or in BORDEAUX_OWNERS (decided, Q2a).
    isOwner: async (principal) => principal.kind === 'person' && principal.id.startsWith('bordeaux:user:') && (await directory(env, team).isOwner(principal.id)),
  })
  const GRANT_METHODS = ['grants', 'createGrant', 'createGrants', 'updateGrant', 'explain', 'revokeGrant'] as const
  const local: Record<string, (caller: Caller, input: never) => Promise<unknown>> = { discovery, me, events }
  for (const method of GRANT_METHODS) local[method] = (caller, input) => (trust[method] as (identity: unknown, input: unknown) => Promise<unknown>)(identityOf(caller), input)
  // A rename writes grants' lines with the channel's: judged here as a grant write is, appended in the board's DO.
  local.renameChannel = (caller, input: In<'renameChannel'>) => trust.renameChannel(identityOf(caller), input, (lines) => remote('renameChannel')(caller, { ...input, lines }))

  // A direct upload's URL is the board's own: the Worker takes its bytes (spec 08, "Files").
  local.uploadStart = async (caller, input) => {
    const started = (await remote('uploadStart')(caller, input)) as { id: string; secret: string; headers: Record<string, string>; expiresAt: string }
    return { id: started.id, url: `${url}/__bordeaux/uploads/${started.id}?t=${started.secret}`, headers: started.headers, expiresAt: started.expiresAt }
  }

  // A board here runs no sync of its own, as a board on upstream's local() runs none (upstream
  // a2.ts `createSync`, `syncs`, `removeSync`): answered here, with no call to the board's DO.
  // Δ the message names what syncs a bordeaux board, not board({ sync }).
  for (const method of ['createSync', 'syncs', 'removeSync']) local[method] = async () => { throw noManagedSync() }

  const methods = Object.fromEntries(METHODS.map((method) => [method, local[method] ?? remote(method)]))

  return {
    ...(methods as unknown as Omit<Backend, 'routes' | 'keeps' | 'bind' | 'trust'>),
    routes: [],
    // The board lives here: board() lets its people in by the grants it keeps.
    keeps: true,
    trust: {
      grants: () => trust.stored(),
      // The newest rename the grants it was decided from had goes with an access to the board's DO,
      // which decides it again if one landed since (upstream a2.ts `agreed`).
      decided: (access, grants) => decidedAt(access, trust.renamedIn(grants)),
    },
    bind(given: BoardBinding) {
      if (binding) throw new Error('durable: this backend already serves a board: create one per board()')
      binding = given
      bindings.set(boardKey(team.id, name), given)
    },
  }
}
