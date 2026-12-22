// One board per Durable Object (`idFromName("<team>/<board>")`). The Worker calls `call()` for each
// protocol method; errors come back as data, since RPC doesn't carry an HttpError's status and code.
import { DurableObject } from 'cloudflare:workers'
import { HttpError } from '@vercel/board'
import { ZodError } from 'zod'
import { BoardEngine, isDuplicate, notKeptHere, type Timer } from './engine.ts'
import { BoardError } from '@vercel/board'
import { derivedId } from '../upstream/client/ids.ts'
import { ref } from '../upstream/server/feed.ts'
import { indexOf } from '../upstream/server/feed.ts'
import { bindingOf } from '../worker/backend.ts'
import { directory } from '../worker/auth.ts'
import { boardOf } from '../worker/boards.ts'
import { configOf } from '../worker/config.ts'
import { boardUrl, envTeam, newerSync, type Team } from '../worker/team.ts'
import { bytes } from '../worker/limits.ts'
import { registry } from '../worker/registry.ts'
import { DESTROYED } from '../worker/directory.ts'
import { scheduledAccess } from '../worker/guests.ts'
import { fromWire, type WireIdentity } from './identity.ts'
import type { Collected, DeadLetter, Failure, Health } from './engine.ts'
import type { Redaction } from './redact.ts'
import { CODES, EventsError, POSTED, SUBSCRIPTIONS_MAX, type Due, type EventsAnswer, type EventsFailure, type SubscribeInput } from './subscriptions.ts'
import { deliver, terminate, verify } from '../mcp/webhooks.ts'
import type { Access } from '@vercel/board/access'
import type { Author } from '../upstream/contract/schemas.ts'

/** What a run that's still going when the runner moves on resolves to. */
const SLOW = Symbol('slow')
import type { BordeauxEnv } from '../worker/env.ts'
import { Reloader, type CallerVersion } from './reload.ts'
export type { CallerVersion } from './reload.ts'

/**
 * How long one run of the board's own code (a watcher, a delivery, a platform event) holds up
 * the next before the runner moves on. The run isn't stopped: it keeps its lease, and its
 * outcome is recorded when it settles. `BORDEAUX_RUN_TIMEOUT_MS` changes it, for tests.
 */
const RUN_MS = 60_000

export type WireError = { status: number; code: string; message: string; hint?: string }
export type Envelope = { ok: true; value: unknown } | { ok: false; error: WireError }

/** The methods this board answers itself; the rest answer 501. */
const KEPT = ['channels', 'createChannel', 'renameChannel', 'actors', 'channelMessages', 'threads', 'message', 'posted', 'post', 'edit', 'delete', 'react', 'label', 'events', 'schemas', 'schema', 'createSchema', 'upload', 'uploadStart', 'uploadFinish', 'attachment', 'schedule', 'schedules', 'cancelSchedule', 'tasks', 'createTask', 'createTasks', 'createdTasks', 'claimReadyTask', 'claimTask', 'renewTask', 'releaseTask', 'completeTask', 'failTask', 'blockTask', 'unblockTask', 'reopenTask', 'assignTask', 'setTaskNeeds', 'cancelTask', 'watchers', 'register', 'matches', 'ack', 'synced', 'linked', 'syncImport', 'syncReceipt', 'syncThread', 'syncFind', 'syncCopies', 'inboxPush', 'inboxNext', 'inboxAck', 'inbox', 'typing', 'listTyping', 'readSource', 'joinSource', 'inboxItems', 'inboxEvents', 'addInboxItem', 'removeInboxItem', 'markInboxItem', 'snoozeInboxItem', 'follow', 'unfollow', 'follows'] as const
type Kept = (typeof KEPT)[number]

/**
 * What a hosted team over its data limit can't do (spec 09, "Limits"): everything that adds to the
 * board, but deleting a message and canceling a schedule, which stop more coming. Of an inbox's
 * methods, adding an item and following add to it; reading, marking, snoozing, removing, and
 * unfollowing don't, though a read keeps a little bookkeeping.
 */
const WRITES = new Set(['createChannel', 'post', 'edit', 'react', 'label', 'schedule', 'createSchema', 'upload', 'uploadStart', 'uploadFinish', 'createTask', 'createTasks', 'claimReadyTask', 'claimTask', 'renewTask', 'releaseTask', 'completeTask', 'failTask', 'blockTask', 'unblockTask', 'reopenTask', 'assignTask', 'setTaskNeeds', 'cancelTask', 'register', 'syncImport', 'syncReceipt', 'syncThread', 'inboxPush', 'joinSource', 'addInboxItem', 'follow'])

/** How often a hosted board tells its team's directory what it stores, at most. */
const REPORT_MS = 60_000
/** The bytes a call adds to the team's files: an upload's, or a direct upload's it started. */
const sizeOf = (method: string, input: unknown) => (method === 'upload' ? (input as { data: Uint8Array }).data.byteLength : method === 'uploadStart' ? (input as { size: number }).size : 0)

const isKept = (method: string): method is Kept => (KEPT as readonly string[]).includes(method)

/** How long one alarm sends MCP Events deliveries before it leaves the rest to the next. */
const DELIVERY_MS = 15_000
/** A subscription's lifetime: what its client asks, from 2 minutes to a day; a day when it asks for none or for no end. */
const TTL_MIN = 2 * 60_000
const TTL_MAX = 24 * 3_600_000
const grant = (ttlMs: number | null | undefined, now: number) => now + Math.min(TTL_MAX, Math.max(TTL_MIN, ttlMs ?? TTL_MAX))

function eventsFailure(error: unknown): EventsFailure {
  if (error instanceof EventsError) return { code: error.code, message: error.message, ...(error.data ? { data: error.data } : {}) }
  console.error('[bordeaux] mcp events:', error)
  return { code: -32603, message: 'internal error' }
}

export function toWireError(error: unknown): WireError {
  if (error instanceof HttpError) return { status: error.status, code: error.code, message: error.message, ...(error.hint !== undefined ? { hint: error.hint } : {}) }
  if (isDuplicate(error)) return { status: 409, code: 'duplicate_id', message: 'that id was already used for a different write' }
  if (error instanceof ZodError) return { status: 400, code: 'invalid_request', message: error.issues[0]?.message ?? 'invalid request' }
  console.error('[bordeaux]', error)
  return { status: 500, code: 'internal', message: 'internal error' }
}

export class BoardDO extends DurableObject<BordeauxEnv> {
  private readonly engine: BoardEngine
  /** Resets this instance once a newer Worker version calls it and it's idle (spec 08, "Deploys"). */
  private readonly reloader: Reloader
  /** A hosted board's last report to its team's directory, and the team's totals it answered. */
  private usage = { at: 0, data: 0, files: 0 }

  constructor(ctx: DurableObjectState, env: BordeauxEnv) {
    super(ctx, env)
    this.engine = new BoardEngine(ctx.storage, {
      bucket: env.FILES ?? null,
      prefix: ctx.id.toString(),
      // board() for this board, in this isolate: its own sync's entries, links, and typing.
      binding: () => {
        const { team, name } = this.boardRef()
        if (!team) return null
        boardOf(this.env, team, name)
        return bindingOf(team.id, name)
      },
    })
    this.reloader = new Reloader(ctx, () => this.env.CF_VERSION_METADATA, () => this.engine.hurry())
    // Nothing runs until the tables have what the log has.
    void ctx.blockConcurrencyWhile(() => this.engine.ready)
  }

  /** The grants and the access session's head, for board()'s policy and the Worker's grant writes. */
  async accessState() {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.accessState()
    })
  }

  /** The board's channels' paths, and the grants with the access session's head: what the Worker judges a rename on. */
  async renameState() {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.renameState()
    })
  }

  async appendAccess(ifIndex: number, events: { type: string; payload: unknown }[]): Promise<Envelope> {
    return this.reloader.spell(async () => {
      try {
        return { ok: true, value: await this.engine.appendAccess(ifIndex, events) }
      } catch (error) {
        return { ok: false, error: toWireError(error) }
      }
    })
  }

  /**
   * The avatar of the nearest profile above `actor` that has one, for `me` (upstream actors.ts
   * `avatarAbove`). It carries the caller's version, as `call` does, so a deploy reaches the board.
   */
  async avatarAbove(actor: string, version?: CallerVersion) {
    this.reloader.newer(version)
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.avatarAbove(actor)
    })
  }

  /** The syncs registered here, for the Worker's discovery to list. */
  async registeredSync() {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.registeredSync()
    })
  }

  /** Where the Worker streams a direct upload's bytes: the key in R2, and how many it may take. */
  async uploadTarget(id: string, secret: string): Promise<Envelope> {
    return this.reloader.spell(async () => {
      try {
        return { ok: true, value: await this.engine.uploadTarget(id, secret) }
      } catch (error) {
        return { ok: false, error: toWireError(error) }
      }
    })
  }

  /**
   * The board this DO is, as the Worker names it (null for the default board), and its team, as
   * the Worker last handed it over: what its alarm sends through. A self-hosted team is the env's,
   * read fresh, so it isn't kept.
   */
  private named(board: string | null | undefined, team: Team | undefined) {
    if (team && team.id !== 'default' && (team.sync || this.boardRef().team?.sync)) {
      // An isolate that kept the team longer may hand over older rows or links: the newer of each stays.
      const sync = newerSync(team.sync, this.boardRef().team?.sync)
      team = { ...team, ...(sync ? { sync } : {}) }
    }
    for (const [key, value] of [['board', board], ['team', team?.id === 'default' ? undefined : team]] as const) {
      if (value === undefined) continue
      const data = JSON.stringify(value)
      if (this.ctx.storage.sql.exec('select 1 from bx_state where key = ? and data = ?', key, data).toArray().length === 0)
        this.ctx.storage.sql.exec('insert into bx_state (key, data) values (?, ?) on conflict (key) do update set data = excluded.data', key, data)
    }
  }

  /** This DO's board and team: a DO no Worker has named a team to is the deployment's own team's. */
  private boardRef(): { team: Team | null; name: string | null } {
    const rows = this.ctx.storage.sql.exec<{ key: string; data: string }>("select key, data from bx_state where key in ('board', 'team')").toArray()
    const found = Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.data) as unknown]))
    // A hosted board no Worker has called yet has no team to act for.
    const team = (found.team as Team | undefined) ?? (this.env.BORDEAUX_HOSTED_URL ? null : envTeam(this.env))
    return { team, name: (found.board as string | null | undefined) ?? null }
  }

  /** Whether the team is active, as the registry said in the last 5 minutes: self-hosted, always. */
  private active = { until: 0, ok: true }

  /**
   * Whether this board may send anything out now: a suspended or uninstalled hosted team's
   * schedules and wakes wait (spec 09), as its requests are refused at the Worker.
   */
  private async teamActive(): Promise<boolean> {
    const { team } = this.boardRef()
    if (!team || team.id === 'default') return true
    if (this.active.until > Date.now()) return this.active.ok
    const record = await registry(this.env).byId(team.id)
    this.active = { until: Date.now() + 5 * 60_000, ok: record?.state === 'active' && !record.held_at }
    return this.active.ok
  }

  /** Runs every timer that's due: a schedule's send (spec 05). A send that fails is tried again later. */
  override async alarm() {
    return this.reloader.spell(() => this.alarmed())
  }

  private async alarmed() {
    await this.engine.ready
    let delivered = false
    for (const timer of this.engine.takeDue(Date.now())) {
      try {
        // A task's lease running out sends nothing; what would wait until the team is back.
        if (timer.kind !== 'lease.due' && !(await this.teamActive())) {
          this.engine.later(timer, Date.now() + 5 * 60_000)
          continue
        }
        if (timer.kind === 'lease.due') await this.engine.leaseDue(timer.payload, timer.name)
        else if (timer.kind === 'wake') await this.wake(timer)
        else if (timer.kind === 'run') await this.runOwn()
        else if (timer.kind === 'deliver') {
          // One pass sends all that's due, however many timers came due with it.
          if (!delivered) await this.deliverEvents()
          delivered = true
        }
        else await this.send(timer)
      } catch (error) {
        console.error(`[bordeaux] ${timer.name} failed:`, (error as Error).message)
        this.engine.retry(timer)
      }
    }
    await this.engine.rearm()
  }

  /**
   * Runs the board's own work that's due (spec 04 config watchers, spec 06 sync): each watcher's
   * match and each sync delivery through board()'s `run`, and each platform event through its
   * `receive`, one item per lane at a time. One that throws is tried again later.
   */
  private async runOwn() {
    const binding = this.binding()
    if (!binding) return
    const { team, name } = this.boardRef()
    const stillExists = team?.id === 'default' && name !== null ? () => directory(this.env, team).hasBoard(name.toLowerCase()) : null
    const until = Date.now() + 10 * 60_000
    const runMs = Number(this.env.BORDEAUX_RUN_TIMEOUT_MS) || RUN_MS
    while (Date.now() < until) {
      // Deleting a board leaves its queue in place. Check the directory before each named
      // delivery, even on a retry or after eviction, without the Worker's existence cache.
      if (stillExists && !(await stillExists())) return
      const items = await this.engine.leaseOwn(stillExists ? 1 : 10)
      if (items.length === 0) return
      for (const item of items) {
        const meta = { trigger: item.id, attempt: item.attempt + 1 }
        const signal = AbortSignal.timeout(runMs)
        const ran = (item.queue.startsWith('@inbox:')
          ? binding.receive(item.queue.slice('@inbox:'.length), item.event as never, { id: item.id, attempt: item.attempt + 1, signal })
          : binding.run(item.queue, item.event as never, meta)
        ).then(
          () => undefined,
          (error: unknown) => error ?? new Error('failed'),
        )
        const outcome = await Promise.race([ran, new Promise<typeof SLOW>((resolve) => setTimeout(() => resolve(SLOW), runMs))])
        if (outcome === SLOW) {
          // Still running: it keeps its lease, so nothing runs it twice, and it's acked when it settles.
          this.ctx.waitUntil(ran.then((error) => this.finish(item, error)))
          continue
        }
        await this.finish(item, outcome)
      }
    }
  }

  /** Records how a run of the board's own code went: done, or an error it's tried again for. */
  private async finish(item: { id: string; queue: string; lease: string; attempt: number }, error: unknown) {
    if (error === undefined) return this.engine.ackOwn(item.id, item.lease)
    this.engine.noteFailure(item.queue, item.id, item.attempt + 1, error)
    await this.engine.ackOwn(item.id, item.lease, (((error as Error)?.message || String(error)) || 'failed').slice(0, 500))
  }

  /** The board's own runs, and matches, that failed lately, newest first, for an operator to read. */
  async ownFailures(): Promise<Failure[]> {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.failures()
    })
  }

  // --- What the board's TailDO follows: a reload hurries `tailFollow`, so it never waits long on one. ---

  /** The log's head and who's who as of it: where a TailDO starts. */
  async tailStart() {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.tailStart()
    })
  }

  /**
   * The board's events after `after`, or the first within `waitMs`: a TailDO's one long-poll. It
   * says which version the board runs, so a TailDO on older code reloads too.
   */
  async tailFollow(after: number, waitMs: number) {
    return this.reloader.spell(async () => {
      await this.engine.ready
      const events = await this.engine.followLog(after, waitMs)
      const own = this.env.CF_VERSION_METADATA
      return { events, version: own ? { id: own.id, timestamp: own.timestamp } : undefined }
    })
  }

  /** The board's events in [gte, lte], 500 at most. */
  async tailHistory(gte: number, lte: number) {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.history(gte, lte)
    })
  }

  /**
   * The channel each of `ids` is in now (a rename moves a message without changing it), and the
   * newest rename that answer includes, which the TailDO may not have followed yet.
   */
  async tailChannelsOf(ids: number[]) {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.channelsOf(ids)
    })
  }

  /** Messages as they were at `index`. */
  async tailMessagesAt(ids: number[], index: number) {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.messagesAt(ids, index)
    })
  }

  /**
   * The board's bookkeeping at a glance: queues, dead letters, the latest failure, timers, and
   * the Worker version this instance runs. It carries no caller version, so it never reloads it.
   */
  async health(): Promise<Health & { version: string | null }> {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return { ...this.engine.health(), version: this.env.CF_VERSION_METADATA?.id ?? null }
    })
  }

  /**
   * Deletes the board: its files in R2, its alarm, and all it stores (spec 09, a hosted team's
   * deletion). It resets itself last, so nothing it held in memory writes again.
   */
  async destroy() {
    const prefix = `boards/${this.ctx.id.toString()}/`
    for (let cursor: string | undefined; this.env.FILES; ) {
      const page = await this.env.FILES.list({ prefix, ...(cursor ? { cursor } : {}) })
      if (page.objects.length > 0) await this.env.FILES.delete(page.objects.map((found) => found.key))
      if (!page.truncated) break
      cursor = page.cursor
    }
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    this.ctx.abort(DESTROYED)
  }

  /** Runs retention now (`bdx gc`, and the Worker's daily cron). */
  async gc(): Promise<Collected> {
    await this.engine.ready
    return this.reloader.spell(() => this.engine.gc())
  }

  /** Ends what a guest taken off this board had waiting to send (spec 11). */
  async guestRemoved(principal: string): Promise<number> {
    return this.reloader.spell(() => this.engine.endSchedulesOf(principal))
  }

  /** What the board's queues gave up on after their last try, newest first. */
  async deadLetters(): Promise<DeadLetter[]> {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.deadLetters()
    })
  }

  /** Scrubs a message out of the board (spec 02, "Redaction"; `bdx redact`). */
  async redact(by: Author, id: string, reason: string): Promise<Envelope> {
    return this.reloader.spell(async () => {
      try {
        await this.engine.ready
        return { ok: true, value: await this.engine.redact(by, id, reason) }
      } catch (error) {
        return { ok: false, error: toWireError(error) }
      }
    })
  }

  /** Every redaction on this board, oldest first. */
  async redactions(): Promise<Redaction[]> {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.redactions()
    })
  }

  /** Puts a dead letter back on its queue: false when there's no such one. */
  async replayDead(id: string): Promise<boolean> {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.replayDead(id)
    })
  }

  /**
   * Wakes a registrant that has matches (spec 04, Δ wake by URL): `POST <url>/wake`, saying which
   * watchers the board holds for it. One wake covers every match since; a failed one is tried again.
   */
  private async wake(timer: Extract<Timer, { kind: 'wake' }>) {
    const target = this.engine.wakeTarget(timer.payload.owner)
    if (!target) return
    // A hosted team's wakes past its limit wait: one wake covers every match until it goes.
    const { team, name } = this.boardRef()
    if (await this.throttled(team)) return this.engine.later(timer, Date.now() + 10_000)
    const url = new URL('wake', target.url.endsWith('/') ? target.url : `${target.url}/`)
    const extra = team ? await configOf(this.env).wakeHeaders?.(url, { team: team.id, name, url: boardUrl(team, name) }) : undefined
    const headers = new Headers(extra)
    headers.set('x-board-watchers', target.hash)
    // Never forward the deployment's credentials to a redirect target.
    const response = await fetch(url, { method: 'POST', headers, redirect: extra ? 'manual' : 'follow' })
    if (!response.ok && response.status !== 202) throw new Error(`${target.url} answered ${response.status} to a wake`)
  }

  /** board() for this board, built in this isolate from the deployment's config: null with no team or binding. */
  private binding() {
    const { team, name } = this.boardRef()
    if (!team) return null
    boardOf(this.env, team, name)
    return bindingOf(team.id, name) ?? null
  }

  /** Whether a hosted team is past its wake rate: its wakes and deliveries wait. */
  private async throttled(team: Team | null) {
    return Boolean(team?.limits && this.env.WAKE_LIMITER && !(await this.env.WAKE_LIMITER.limit({ key: team.id })).success)
  }

  /** What a person who subscribed may read now, as board()'s policy says. */
  private readerNow(principal: string, handle: string) {
    const binding = this.binding()
    if (!binding) throw new Error('the board has no binding to judge access through')
    return binding.accessNow({ id: principal, kind: 'person', handle })
  }

  /**
   * Keeps an MCP Events subscription to this board's posts, or renews it (spec 10, "Events"). The
   * person must read the channel or thread it names, or somewhere for a subtree. A new endpoint
   * echoes a challenge first, and each person keeps at most SUBSCRIPTIONS_MAX here.
   */
  async eventsSubscribe(input: SubscribeInput, board: string | null, team: Team, version?: CallerVersion): Promise<EventsAnswer> {
    this.reloader.newer(version)
    return this.reloader.spell(async () => {
      try {
        await this.engine.ready
        this.named(board, team)
        const now = Date.now()
        const access = await this.readerNow(input.principal, input.handle)
        if (!access?.anywhere('read')) throw new EventsError(CODES.forbidden, "you can't read this board")
        let root: number | undefined
        if (input.filter.thread !== undefined) {
          const found = await this.engine.threadRoot(input.filter.thread)
          if (!found || found.deleted || !access.readable(found.channel)) throw new EventsError(CODES.notFound, `no thread ${input.filter.thread} you can read on this board`, { kind: 'thread' })
          root = found.id
        } else if (input.filter.channel !== undefined && !access.readable(input.filter.channel)) {
          throw new EventsError(CODES.forbidden, `you can't read ${input.filter.channel}`)
        }
        // A new endpoint proves it wants deliveries first. The cap is checked again as it's kept;
        // here it saves a person past it the challenge.
        const subscriptions = this.engine.subscriptions
        if (!subscriptions.find(input.id, now) && subscriptions.heldBy(input.principal, now) < SUBSCRIPTIONS_MAX && !subscriptions.verified(input.principal, input.url, now))
          await verify(input.url, input.secret, input.id)
        return { ok: true, value: await this.engine.subscribe(input, root, grant(input.ttlMs, now), now) }
      } catch (error) {
        return { ok: false, error: eventsFailure(error) }
      }
    })
  }

  /** Ends a person's subscription now, and drops what it had waiting. */
  async eventsUnsubscribe(id: string, board: string | null, team: Team, version?: CallerVersion): Promise<EventsAnswer> {
    this.reloader.newer(version)
    return this.reloader.spell(async () => {
      await this.engine.ready
      this.named(board, team)
      if (!this.engine.subscriptions.remove(id)) return { ok: false, error: { code: CODES.notFound, message: 'no such subscription', data: { kind: 'subscription' } } }
      return { ok: true, value: { resultType: 'complete' } }
    })
  }

  /**
   * Sends what MCP Events' subscriptions have due (spec 10, "Events"), as each subscriber may read
   * now: a post they can no longer read is dropped, and a subscriber who can read nothing here is
   * sent `terminated` and their subscription ends.
   */
  private async deliverEvents() {
    const { team, name } = this.boardRef()
    if (!team) return
    const subscriptions = this.engine.subscriptions
    // A hosted team past its rate sends later, as its wakes do: before anything is held for sending.
    if (subscriptions.nextDue() === null) return
    if (await this.throttled(team)) {
      this.engine.later({ name: `deliver-${Date.now() + 10_000}`, dueAt: 0, kind: 'deliver', payload: {}, attempt: 1 }, Date.now() + 10_000)
      return
    }
    // A slow endpoint holds this alarm, so a run stops after DELIVERY_MS and arms the rest.
    const until = Date.now() + DELIVERY_MS
    for (let pass = 0; pass < 4 && Date.now() < until; pass++) {
      const due = subscriptions.due(Date.now(), 25)
      if (due.length === 0) break
      await Promise.all(
        Map.groupBy(due, (one) => one.subscription.id)
          .values()
          .map(async (items) => {
            const { subscription } = items[0]!
            // In order within a subscription, and none after one fails: its endpoint is down or slow,
            // and the rest come back once their hold lapses. Each POST is decided as things are when
            // it starts: an unsubscribe or a revoked grant mid-run stops the rest.
            for (const [at, item] of items.entries()) {
              const access = await this.readerNow(subscription.principal, subscription.handle)
              // Looked up after the await: an unsubscribe that landed meanwhile stops it, and a
              // renewal's new secret signs it.
              const live = subscriptions.find(subscription.id, Date.now())
              if (!live) return
              if (!access?.anywhere('read')) {
                subscriptions.remove(subscription.id)
                return terminate(subscription.url, subscription.secrets, subscription.id, 'Access revoked')
              }
              if (Date.now() >= until) return subscriptions.release(items.slice(at).map((one) => one.id))
              if (!(await this.deliverOne({ ...item, subscription: live }, access, { team: team.id, board: name }))) return
            }
          }),
      )
    }
    this.engine.armDeliveries()
  }

  /** Sends one delivery, or drops it when its subscriber can't read its channel now: whether the endpoint failed it. */
  private async deliverOne(item: Due, access: Access, where: { team: string; board: string | null }): Promise<boolean> {
    const subscriptions = this.engine.subscriptions
    if (!access.readable(item.channel)) {
      subscriptions.drop(item.id)
      return true
    }
    const { eventId, timestamp, data } = item.body
    const body = JSON.stringify({
      eventId,
      name: POSTED,
      timestamp,
      data: { ...data, team_id: where.team, board_id: where.board ?? 'default', board_name: where.board },
      cursor: subscriptions.watermark(item.subscription.id),
    })
    const outcome = await deliver(item.subscription.url, item.subscription.secrets, item.subscription.id, item.id, body)
    if (subscriptions.settle(item, outcome, Date.now())) this.engine.noteFailure('(mcp events)', item.subscription.id, 0, new Error(`gave up on post ${item.idx}: ${outcome.ok ? 'ok' : outcome.error}`))
    return outcome.ok
  }

  /**
   * A schedule's send, as its creator, through board(): its middleware sees it as any post, and the
   * creator's access is worked out again by board()'s policy now (upstream schedules.ts `due`).
   */
  private async send(timer: Extract<Timer, { kind: 'schedule.due' }>) {
    const { id, n, at } = timer.payload
    // A timer that fires this early just waits again.
    if (Date.now() < at - 1000) return this.engine.retry({ ...timer, attempt: 0 })
    const due = await this.engine.dueSend(timer.payload)
    if ('skip' in due) return
    const { schedule } = due
    const { team, name } = this.boardRef()
    if (!team) throw new Error('the board has no team to send as')
    boardOf(this.env, team, name)
    const binding = bindingOf(team.id, name)
    if (!binding) throw new Error('the board has no binding to send through')
    const access = await scheduledAccess(this.env, team, name, schedule, await binding.accessNow(schedule.as.principal))
    if (!access) return this.engine.endSchedule(id, 'revoked')
    const handle = binding.handle({ identity: { ...schedule.as, principal: { ...schedule.as.principal, access } }, origin: { via: { kind: 'schedule', id }, schedule: { id, n } } })
    // A retry after the post landed gets the same ID, so the board hands back the message it already posted.
    const input = {
      id: await derivedId('board-schedule', String(id), String(n)),
      text: schedule.text,
      labels: schedule.labels,
      noSync: schedule.noSync,
      ...(schedule.attachments.length ? { attachments: schedule.attachments.map((file) => file.id) } : {}),
    }
    try {
      const posted = schedule.re === null ? await handle.post(schedule.channel, input) : await handle.reply(ref(schedule.re), input)
      this.engine.fired(id, n, at, indexOf(posted.id)!)
    } catch (error) {
      const refused = error instanceof BoardError || error instanceof HttpError ? error : null
      if (refused?.code === 'dropped') return this.engine.endSchedule(id, 'dropped')
      if (refused && (refused.status === 403 || refused.status === 404)) return this.engine.endSchedule(id, 'revoked')
      throw error
    }
  }

  /** The board's whole log as JSON lines, a page at a time (`bdx export`). */
  async exportPage(after: { session: string; index: number } | null) {
    return this.reloader.spell(async () => {
      await this.engine.ready
      return this.engine.exportPage(after)
    })
  }

  /** An export, into this board while it's empty (`bdx import`). */
  async importLines(lines: string[]): Promise<Envelope> {
    return this.reloader.spell(async () => {
      try {
        return { ok: true, value: await this.engine.importLines(lines) }
      } catch (error) {
        return { ok: false, error: toWireError(error) }
      }
    })
  }

  async call(method: string, wire: WireIdentity, input: unknown, board?: string | null, version?: CallerVersion, team?: Team): Promise<Envelope> {
    this.reloader.newer(version)
    return this.reloader.spell(() => this.answer(method, wire, input, board, team))
  }

  private async answer(method: string, wire: WireIdentity, input: unknown, board?: string | null, team?: Team): Promise<Envelope> {
    try {
      this.named(board, team)
      if (!isKept(method)) throw notKeptHere(method)
      const caller = fromWire(wire)
      const limits = (team ?? this.boardRef().team)?.limits
      if (limits && WRITES.has(method)) {
        await this.report()
        this.withinLimits(limits, method, caller.principal.id, input)
      }
      // `tasks` is the task list's method; the engine names it apart from its task store.
      const run = (method === 'tasks' ? this.engine.tasksList : this.engine[method]) as (caller: ReturnType<typeof fromWire>, input: unknown) => Promise<unknown>
      // With an access of one moment with the board's channels: decided again after a rename it didn't have.
      const value = await this.engine.agreed(method, wire, (as, again) => {
        // What runs again answers what's there and doesn't wait again (upstream a2.ts).
        const asked = input as { wait?: number } | undefined
        return run.call(this.engine, as, again && asked?.wait ? { ...asked, wait: 0 } : input)
      })
      // A file counts at once, so a burst of uploads can't wait out the minute.
      if (limits) this.usage.files += sizeOf(method, input)
      return { ok: true, value }
    } catch (error) {
      return { ok: false, error: toWireError(error) }
    }
  }

  /** A hosted team's limits on a call, as this board last heard its team's totals (spec 09, "Limits"). */
  private withinLimits(limits: NonNullable<Team['limits']>, method: string, owner: string, input: unknown) {
    if (WRITES.has(method) && this.usage.data > limits.dataBytes)
      throw new HttpError(413, 'limit_data', `this team's boards hold ${bytes(this.usage.data)}, over its ${bytes(limits.dataBytes)}: reading and bdx export still work`)
    const size = sizeOf(method, input)
    if (size > 0 && this.usage.files + size > limits.fileBytes)
      throw new HttpError(413, 'limit_files', `this team's files would be over its ${bytes(limits.fileBytes)}: it has ${bytes(this.usage.files)}`)
    if (method === 'register' && this.engine.watcherCount(owner) + Object.keys((input as { watch: object }).watch).length > limits.watchers)
      throw new HttpError(403, 'limit_watchers', `a board holds at most ${limits.watchers} registered watchers`)
  }

  /**
   * Before a hosted board's write is checked: what it stores, and its files' bytes, to its team's
   * directory, at most once a minute; the team's totals come back. The first write since the DO
   * started reports before it's checked, and a board over the limit still learns when the
   * team's totals go down.
   */
  private async report() {
    if (Date.now() - this.usage.at < REPORT_MS) return
    this.usage.at = Date.now()
    const { team, name } = this.boardRef()
    if (!team) return
    try {
      const totals = await this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName(team.id)).usage(name ?? '', this.ctx.storage.sql.databaseSize, this.engine.fileBytes())
      this.usage = { at: this.usage.at, ...totals }
    } catch (error) {
      console.error('[bordeaux] the board could not report its usage:', (error as Error)?.message ?? error)
    }
  }
}
