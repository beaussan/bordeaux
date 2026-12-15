// Who's who, which channels there are, and where each actor was first assigned a task: upstream's
// actors, channels, and assigned reducers (src/contract/reducers.ts), folded as each batch lands and
// kept in tables beside the log, so a Durable Object that restarts loads them instead of replaying
// the log.
import { BOARD_SESSION, type BoardEvent } from '../upstream/contract/events.ts'
import { channelOfPost, foldActors, type Actor, type ActorsState, type Channel, type ChannelsState } from '../upstream/contract/folds.ts'
import { own, setOwn } from '../upstream/contract/own.ts'
import { actorAbove } from '../upstream/contract/profiles.ts'

/** Notes that `from` became `to` at event `index`: where the fold, a load, and a TailDO's follow each keep a rename. */
export function noteMove(channels: ChannelsState, from: string, to: string, index: number) {
  ;(own(channels.moved, from) ?? setOwn(channels.moved, from, [])).push({ to, index })
  channels.renamed = index
}

export function createViewTables(storage: DurableObjectStorage) {
  storage.sql.exec('create table if not exists bx_actors (id text primary key, data text not null)')
  storage.sql.exec('create table if not exists bx_channels (path text primary key, data text not null)')
  // Each rename of a channel, in the order the log has them: upstream's `moved` and `renamed`.
  storage.sql.exec('create table if not exists bx_channel_moves (idx integer primary key, from_path text not null, to_path text not null)')
  // A board from before 0.74 has tasks and no table of who they were for: it's built once from the log.
  const fresh = storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = 'bx_assigned'").toArray().length === 0
  storage.sql.exec('create table if not exists bx_assigned (actor text primary key, idx integer not null)')
  if (fresh)
    storage.sql.exec(
      `insert or ignore into bx_assigned (actor, idx)
       select json_extract(payload, '$.for'), min(idx) from bx_log
       where session = ? and type in ('task.created', 'task.assigned') and json_extract(payload, '$.for') is not null
       group by 1`,
      BOARD_SESSION,
    )
}

const emptyChannel = (path: string): Channel => ({ path, lastIndex: 0, messages: 0, threads: 0 })

/**
 * upstream's `channelsReducer` fold (`board.channels.v3`), at the pinned commit: the paths it
 * changed, and the one it took away. A rename moves the channel's entry, and says so in `moved`.
 */
function foldChannels(state: ChannelsState, event: BoardEvent): { changed: string[]; gone?: string } {
  const { byPath } = state
  if (event.type === 'channel.created') {
    if (own(byPath, event.payload.channel)) return { changed: [] }
    setOwn(byPath, event.payload.channel, emptyChannel(event.payload.channel))
    return { changed: [event.payload.channel] }
  }
  if (event.type === 'channel.renamed') {
    // The channel as it was, under its new path. A write renames only one that's there, to a path that's free.
    const { from, to } = event.payload
    const entry = own(byPath, from)
    if (!entry || own(byPath, to)) return { changed: [] }
    delete byPath[from]
    entry.path = to
    setOwn(byPath, to, entry)
    ;(own(state.moved, from) ?? setOwn(state.moved, from, [])).push({ to, index: event.index })
    state.renamed = event.index
    return { changed: [to], gone: from }
  }
  if (event.type !== 'message.posted') return { changed: [] }
  const { re } = event.payload
  const channel = channelOfPost(state, event.payload.channel, re)
  const entry = own(byPath, channel) ?? setOwn(byPath, channel, emptyChannel(channel))
  entry.lastIndex = event.index
  entry.messages += 1
  if (re === null) entry.threads += 1
  return { changed: [channel] }
}

export class Views {
  readonly actors: ActorsState = { byId: {}, byHandle: {} }
  readonly channels: ChannelsState = { byPath: {}, moved: {}, renamed: 0 }
  /** By actor, the index of the first event that assigned them a task (upstream `assignedReducer`). */
  readonly assigned: Record<string, number> = {}

  constructor(private readonly storage: DurableObjectStorage) {
    // Each actor as the fold left it: `host` sticks once seen, which its last actor.seen may not say.
    for (const row of storage.sql.exec<{ id: string; data: string }>('select id, data from bx_actors').toArray()) {
      const actor = JSON.parse(row.data) as Actor
      setOwn(this.actors.byId, row.id, actor)
      const key = actor.handle.toLowerCase()
      ;(own(this.actors.byHandle, key) ?? setOwn(this.actors.byHandle, key, [])).push(row.id)
    }
    for (const row of storage.sql.exec<{ path: string; data: string }>('select path, data from bx_channels').toArray())
      setOwn(this.channels.byPath, row.path, JSON.parse(row.data) as Channel)
    for (const row of storage.sql.exec<{ idx: number; from_path: string; to_path: string }>('select idx, from_path, to_path from bx_channel_moves order by idx').toArray()) {
      noteMove(this.channels, row.from_path, row.to_path, Number(row.idx))
    }
    for (const row of storage.sql.exec<{ actor: string; idx: number }>('select actor, idx from bx_assigned').toArray()) setOwn(this.assigned, row.actor, Number(row.idx))
  }

  /** Folds a batch of the board's events and writes what changed: inside the log's transaction. */
  fold(rows: readonly BoardEvent[]) {
    for (const event of rows) {
      if (event.type === 'actor.seen') {
        // The fold also meets the profiles above a profile it hasn't met (`claude` for `claude/812`): each is kept too.
        const above: string[] = []
        for (let id = actorAbove(event.payload.actor); id !== null; id = actorAbove(id)) if (!own(this.actors.byId, id)) above.push(id)
        foldActors(this.actors, event)
        for (const id of [event.payload.actor, ...above]) {
          const actor = own(this.actors.byId, id)
          if (actor) this.storage.sql.exec('insert into bx_actors (id, data) values (?, ?) on conflict (id) do update set data = excluded.data', id, JSON.stringify(actor))
        }
        continue
      }
      if ((event.type === 'task.created' || event.type === 'task.assigned') && event.payload.for !== null && own(this.assigned, event.payload.for) === undefined) {
        setOwn(this.assigned, event.payload.for, event.index)
        this.storage.sql.exec('insert or ignore into bx_assigned (actor, idx) values (?, ?)', event.payload.for, event.index)
        continue
      }
      const { changed, gone } = foldChannels(this.channels, event)
      if (gone !== undefined && event.type === 'channel.renamed') {
        this.storage.sql.exec('delete from bx_channels where path = ?', gone)
        this.storage.sql.exec('insert into bx_channel_moves (idx, from_path, to_path) values (?, ?, ?)', event.index, gone, event.payload.to)
      }
      for (const path of changed)
        this.storage.sql.exec('insert into bx_channels (path, data) values (?, ?) on conflict (path) do update set data = excluded.data', path, JSON.stringify(own(this.channels.byPath, path)))
    }
  }
}
