// SHIM (bordeaux): the shape of upstream's board reads that the vendored feed uses.
import type { ChannelsState, Message } from '../contract/folds.ts'
import type { Access } from './access.ts'
import type { Reader } from './feed.ts'
import type { Renames } from './renames.ts'

export type BoardReads = {
  messagesAt(ids: readonly number[], index: number, signal?: AbortSignal): Promise<Map<number, Message>>
  reader(access: Access, messages: Iterable<Message>): Promise<Reader>
  /** The board's channels, every rename of one, and the log's head they're of. */
  channels(): Promise<{ state: ChannelsState; index: number }>
  /** The channel each of `ids` is in once the tables have applied `index`. */
  channelsOf(ids: readonly number[], index: number, signal?: AbortSignal): Promise<Map<number, string>>
  /** What this instance has seen of the board's renames. */
  renames: Pick<Renames, 'saw'>
}
