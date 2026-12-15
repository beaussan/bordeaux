import { AsyncLocalStorage } from 'node:async_hooks'
import type { Access } from './access.ts'

/**
 * An access was asked about a channel after the board saw a rename its grants didn't have. Only
 * the engine sees it: the call it was asked in runs again, with its caller's access as it is now.
 */
export class StaleAccess extends Error {
  override name = 'StaleAccess'
  constructor() {
    super("this access was decided before a channel's rename")
  }
}

/**
 * What one instance of a local board knows of its channels' renames, so that what says where a
 * message is and what decides who reads it there are of one moment.
 *
 * A rename moves a channel's messages and the grants' lines that decide it, in one write to two
 * logs. The grants are read from one, and where a message is from the other: its tables, its
 * channels, its feed. Read at two moments, a rename between them pairs a channel's old path with
 * its new grants, or its new path with its old ones, and either opens a private channel.
 *
 * So the instance keeps the index of the newest rename anything it read has shown it (`seen`), and
 * holds both sides to it. The tables answer no read before they've applied it (`createReads`). And
 * an access decided from grants older than it answers nothing by a channel's path: asked, it
 * throws `StaleAccess`, and the call runs again with the access its caller has now (`guarded`).
 * A write runs again only while it has written nothing (`writing`). On a board that never renamed
 * a channel, `seen` is 0 and nothing waits or runs again.
 */
export function createRenames() {
  let seen = 0
  /** Each access held here: the one grants decided, and the newest rename those grants had. */
  const decided = new WeakMap<Access, { access: Access; at: number }>()

  /** Whether a rename newer than the grants `access` was decided from has been seen here: never, for one grants didn't decide. */
  const stale = (access: Access): boolean => {
    const from = decided.get(access)
    return from !== undefined && seen > from.at
  }

  /**
   * `access`, decided from grants that had the board's renames through `at`, answering by a
   * channel's path only while no newer rename has been seen: `answers` says whether it does, or
   * throws. What doesn't go by a path (`readsAll`, `everywhere`, `anywhere`) a rename leaves as
   * it was.
   */
  function held(access: Access, at: number, answers: () => boolean): Access {
    const holding: Access = {
      ...access,
      can: (permission, channel) => answers() && access.can(permission, channel),
      readable: (channel) => answers() && access.readable(channel),
      at: (permission, pattern) => answers() && access.at(permission, pattern),
      narrow: (scope) => held(access.narrow(scope), at, answers),
    }
    decided.set(holding, { access, at })
    return holding
  }

  /** An access that throws `StaleAccess` when asked by a path after a newer rename was seen: for what can run again. */
  const guarded = (access: Access, at: number): Access =>
    held(access, at, () => {
      if (seen > at) throw new StaleAccess()
      return true
    })

  /** The write each call here is making, and whether it has landed. */
  const writes = new AsyncLocalStorage<{ landed: boolean }>()

  /**
   * Runs `call` as a write of its own, whoever makes it. One made while another runs (a
   * consumer's, in the request that woke it) lands for itself alone: the other still runs again.
   */
  const apart = <T>(call: () => Promise<T>): Promise<T> => writes.run({ landed: false }, call)

  /**
   * Runs a write with a guarded `access` as a write holds it, and any other as it is. Until the
   * write lands (`landed`), it throws `StaleAccess` like any guarded one: nothing was written,
   * and no answer a rename made wrong decided anything, so the write runs again. Once it landed
   * it can't, so from there the access answers no: the write stands, and is answered as to a
   * writer who can't read where it went.
   */
  function writing<T>(access: Access, call: (access: Access) => Promise<T>): Promise<T> {
    const from = decided.get(access)
    if (!from) return apart(() => call(access))
    const write = { landed: false }
    const answers = () => {
      if (seen <= from.at) return true
      if (!write.landed) throw new StaleAccess()
      return false
    }
    return writes.run(write, () => call(held(from.access, from.at, answers)))
  }

  return {
    /** The index of the newest rename seen here, 0 when none was. */
    seen: () => seen,
    /** Something read here showed the rename at `index` of the board's log: a read of the grants, the tables, the channels, or the feed. */
    saw(index: number): void {
      if (index > seen) seen = index
    },
    guarded,
    writing,
    apart,
    /** The write this call is making has landed: it won't run again. */
    landed(): void {
      const write = writes.getStore()
      if (write) write.landed = true
    },
    stale,
  }
}

export type Renames = ReturnType<typeof createRenames>
