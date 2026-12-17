import { describe, expect, it } from 'vitest'
import { api, tokenFor } from './helpers.ts'

const labelsOf = async (token: string, id: string) => (await api(token, 'GET', `/messages/${id}`)).body.message.labels

describe("a label under board.author.", () => {
  it("is set by a post, and changed only by whoever may edit the message", async () => {
    const token = await tokenFor(401, 'ada')
    const author = { 'x-board-profile': 'writer' }
    const other = { 'x-board-profile': 'reader' }
    const posted = await api(token, 'POST', '/messages', { channel: 'author-labels', text: 'ship it', labels: { 'board.author.wake': 'none' } }, author)
    expect([posted.status, posted.body.message.labels]).toEqual([201, { 'board.author.wake': 'none' }])
    const id = posted.body.message.id

    // Another profile can't set, unset, or add one, and a refused write changes nothing, its other labels included.
    for (const write of [{ set: { 'board.author.wake': 'all' } }, { unset: ['board.author.wake'] }, { set: { 'board.author.added': 'x', seen: 'no' } }]) {
      const refused = await api(token, 'POST', `/messages/${id}/labels`, write, other)
      expect([refused.status, refused.body.error?.code ?? refused.body.code]).toEqual([403, 'forbidden'])
    }
    expect(await labelsOf(token, id)).toEqual({ 'board.author.wake': 'none' })

    // Any other label is still anyone's who may label.
    expect((await api(token, 'POST', `/messages/${id}/labels`, { set: { seen: 'yes' } }, other)).status).toBe(200)
    // The author changes it, and so does their principal, who may edit what its profiles wrote.
    expect((await api(token, 'POST', `/messages/${id}/labels`, { set: { 'board.author.wake': 'all' } }, author)).status).toBe(200)
    expect(await labelsOf(token, id)).toEqual({ 'board.author.wake': 'all', seen: 'yes' })
    expect((await api(token, 'POST', `/messages/${id}/labels`, { unset: ['board.author.wake'] })).status).toBe(200)
    expect(await labelsOf(token, id)).toEqual({ seen: 'yes' })

    // The rest of board. stays the board's own.
    const reserved = await api(token, 'POST', `/messages/${id}/labels`, { set: { 'board.other': 'x' } }, author)
    expect(reserved.status).toBe(400)
  })
})
