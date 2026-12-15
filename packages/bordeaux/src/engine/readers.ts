// Readers' sessions: each actor's inbox (`reader:<actor>`) and what it follows (`following:<actor>`),
// as upstream keeps them beside the board's log (upstream src/contract/contract.ts `readersContract`).
// Here they're sessions of the board DO's one log, `bx_log`, and each session's fold is kept in
// `bx_state` under the session's name, caught up from the log whenever it's read.
import { z } from 'zod'
import { ActorId, ChannelPath, CHANNEL_PATTERN_MAX, MessageId } from '../upstream/contract/schemas.ts'
import type { Log, NewEvent } from './log.ts'

/** `reader:vercel:user:u_1+claude`: one actor's inbox (upstream `readerSession`). */
export const readerSession = (actor: string) => `reader:${actor}`
/** `following:vercel:user:u_1+claude`: what an actor follows, and how far the board's log has been gone through for them (upstream `followingSession`). */
export const followingSession = (actor: string) => `following:${actor}`
/** The prefixes of readers' sessions, whose events `readerEvents` checks. */
export const READER_PREFIXES = ['reader:', 'following:'] as const

const Millis = z.number().int().nonnegative()
const Reader = ActorId
const Item = { reader: Reader, thread: MessageId, message: MessageId.nullable() }
const Reason = z.enum(['mention', 'task', 'channel', 'thread', 'added'])
const Followed = z.string().min(1).max(CHANNEL_PATTERN_MAX)
const At = z.number().int().nonnegative()

/** Upstream's `readersContract` events, checked as they're appended. */
export const readerEvents = {
  'channel.followed': z.object({ reader: Reader, channel: Followed }),
  'channel.unfollowed': z.object({ reader: Reader, channel: Followed }),
  'thread.followed': z.object({ reader: Reader, thread: MessageId, by: z.literal('mentioned').optional(), when: Millis.optional() }),
  'thread.unfollowed': z.object({ reader: Reader, thread: MessageId }),
  'thread.posted': z.object({ reader: Reader, thread: MessageId, at: At, when: Millis }),
  'log.taken': z.object({ reader: Reader, through: At }),
  /** (server) The board renamed a channel `reader` has an item in: each of their items in `from` is in `to` from here on. */
  'channel.renamed': z.object({ reader: Reader, from: ChannelPath, to: ChannelPath }),
  'item.arrived': z.object({ ...Item, channel: ChannelPath, arrived: MessageId, reasons: z.array(Reason).min(1), at: Millis.optional(), task: z.enum(['assigned', 'ready']).optional() }),
  'item.added': z.object({ ...Item, channel: ChannelPath, last: MessageId }),
  'item.removed': z.object({ ...Item, channel: ChannelPath }),
  'item.read': z.object({ ...Item, through: MessageId }),
  'item.unread': z.object({ ...Item, from: MessageId, unread: z.array(MessageId).max(1000) }),
  'item.snoozed': z.object({ ...Item, until: Millis.nullable() }),
  'item.woke': z.object({ ...Item, until: Millis }),
}

type ReaderEvents = typeof readerEvents
/** One event of a reader's session, as the log gives it back. */
export type ReaderEvent = { [K in keyof ReaderEvents]: { type: K; id: string; index: number; createdAt: Date; payload: z.infer<ReaderEvents[K]> } }[keyof ReaderEvents]

/** A fold of a reader's session: what upstream builds with A2's `reducer({ … }).fold(…)`. */
export type Reducer<S> = { name: string; initial(): S; fold(state: S, event: ReaderEvent): S }

/** Upstream's `reducer({ contract, name, initialState }).fold(fn)`, as a plain fold. */
export const reducer = <S>(options: { contract?: unknown; name: string; initialState: S }) => ({
  fold: (fold: (state: S, event: ReaderEvent) => S): Reducer<S> => ({ name: options.name, initial: () => structuredClone(options.initialState), fold }),
})

/** One reader session, in the shape upstream's inbox reads and appends through. */
export type ReaderSession = {
  state<S>(reducer: Reducer<S>): Promise<{ state: S; index: number }>
  append(...events: NewEvent[]): Promise<void>
  history(range: { gte: number; lte: number }): Promise<ReaderEvent[]>
  stream(options: { startAfter: number }): AsyncIterable<unknown>
}
export type ReaderStore = { session(name: string): ReaderSession }

/** How many events a fold takes from the log at a time while it catches up. */
const PAGE = 500
/**
 * The most JSON a session's fold keeps in `bx_state`: well under a DO SQLite row's 8 MB. A fold
 * that's bigger is kept in this instance's memory instead, and folded from the log again after a
 * restart, so a large inbox still reads, and its reader can still remove from it.
 */
const CHECKPOINT_MAX = 2_000_000

/** Readers' sessions on the board DO's log. */
export function readerStore(storage: DurableObjectStorage, log: Log, options: { checkpointMax?: number } = {}): ReaderStore {
  const checkpointMax = options.checkpointMax ?? CHECKPOINT_MAX
  /** Folds too big for `bx_state`, by session. */
  const big = new Map<string, { fold: string; index: number; state: unknown }>()

  /** A session's fold, as `bx_state` (or `big`) keeps it, caught up to the session's head. */
  function state<S>(session: string, reducer: Reducer<S>): { state: S; index: number } {
    const [row] = storage.sql.exec<{ data: string }>('select data from bx_state where key = ?', session).toArray()
    const kept = (big.get(session) ?? (row ? JSON.parse(row.data) : null)) as { fold: string; index: number; state: S } | null
    // A fold that isn't this one's (another version's) starts again from the session's first event.
    let { index, state } = kept && kept.fold === reducer.name ? kept : { index: 0, state: reducer.initial() }
    const head = log.head(session)
    if (index >= head) return { state, index }
    // One kept in memory was handed out already: it's folded on a copy, never under its reader.
    if (kept && big.get(session) === kept) state = structuredClone(state)
    while (index < head) {
      const page = log.history({ gte: index + 1, lte: Math.min(head, index + PAGE) }, session) as unknown as ReaderEvent[]
      if (page.length === 0) break
      for (const event of page) state = reducer.fold(state, event)
      index = page.at(-1)!.index
    }
    const data = JSON.stringify({ fold: reducer.name, index, state })
    if (data.length > checkpointMax) {
      big.set(session, { fold: reducer.name, index, state })
      storage.sql.exec('delete from bx_state where key = ?', session)
    } else {
      big.delete(session)
      storage.sql.exec('insert into bx_state (key, data) values (?, ?) on conflict (key) do update set data = excluded.data', session, data)
    }
    return { state, index }
  }

  return {
    session: (name) => ({
      state: async (reducer) => state(name, reducer),
      append: async (...events) => {
        log.append(name, events)
      },
      history: async (range) => log.history(range, name) as unknown as ReaderEvent[],
      stream: (options) => log.stream(options, name),
    }),
  }
}
