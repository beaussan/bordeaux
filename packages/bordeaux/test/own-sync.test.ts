import { env, evictDurableObject, runDurableObjectAlarm, SELF } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { boardKey } from '../src/worker/backend.ts'
import { desk, platform } from './config.ts'
import { api, BASE, tokenFor } from './helpers.ts'

const board = (name: string | null = null) => env.BOARD.get(env.BOARD.idFromName(boardKey('default', name)))
/** Runs the board's own work until `done` holds, as its alarm would. */
async function until<T>(done: () => Promise<T | undefined | null | false>, name: string | null = null): Promise<T> {
  for (const deadline = Date.now() + 4000; Date.now() < deadline; ) {
    await runDurableObjectAlarm(board(name))
    const found = await done()
    if (found) return found
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('timed out')
}

describe("a deployment's own sync", () => {
  it('brings a platform thread onto the board, and sends a board reply back to it', async () => {
    const token = await tokenFor(95, 'helper')
    const webhook = await SELF.fetch(`${BASE}/webhooks/chat`, { method: 'POST', body: JSON.stringify({ type: 'message', threadId: 'chat:C1:100', id: '100', text: 'the printer is on fire', user: 'U2', name: 'Ana' }) })
    expect(webhook.status).toBe(200)

    const root = await until(async () => (await api(token, 'GET', '/messages?channel=support')).body.messages?.find((m: { text: string }) => m.text === 'the printer is on fire'))
    expect(root).toMatchObject({ from: 'chat', author: { name: 'Ana', kind: 'external' } })

    await api(token, 'POST', '/messages', { re: root.id, text: 'putting it out' })
    const sent = await until(async () => platform.posts.find((post) => post.text.includes('putting it out')))
    expect(sent.threadId).toBe('chat:C1:100')
  })

  it('names a profile under another that wrote a reply or that the reply mentions, as upstream 0.80.1 does', async () => {
    const token = await tokenFor(96, 'nia')
    const webhook = await SELF.fetch(`${BASE}/webhooks/chat`, { method: 'POST', body: JSON.stringify({ type: 'message', threadId: 'chat:C1:200', id: '200', text: 'who is on call', user: 'U3', name: 'Bo' }) })
    expect(webhook.status).toBe(200)
    const root = await until(async () => (await api(token, 'GET', '/messages?channel=support')).body.messages?.find((m: { text: string }) => m.text === 'who is on call'))

    // A session of claude writes first, so the board knows it; then it replies and names another session.
    await api(token, 'POST', '/messages', { channel: 'profiles', text: 'here' }, { 'x-board-profile': 'claude/7' })
    await api(token, 'POST', '/messages', { re: root.id, text: 'me, with @nia/claude/7' }, { 'x-board-profile': 'claude/812' })
    const sent = await until(async () => platform.posts.find((post) => post.text.includes('me, with')))
    expect(JSON.parse(sent.text).markdown).toBe('**claude via nia**: me, with claude')
  })
})

describe("a named board's own sync", () => {
  it('keeps discovery, webhooks, credentials and health on the selected board', async () => {
    const owner = await tokenFor(1, 'owner')
    const hook = (name: string) => SELF.fetch(`${BASE}/b/${name}/webhooks/chat`, { method: 'POST' })
    expect((await hook('desk')).status).toBe(404)
    for (const name of ['Desk', 'other']) await api(owner, 'POST', '/admin/boards', { name })
    expect((await api(owner, 'GET', '/b/desk/')).body.sync).toEqual([{ key: 'chat', platform: 'chat' }])
    expect((await api(owner, 'GET', '/b/other/')).body.sync).toEqual([])
    expect((await hook('other')).status).toBe(404)
    expect((await api(owner, 'POST', '/b/desk/messages', { channel: 'ops', text: 'wrong audience' })).status).toBe(401)
    expect((await api(owner, 'GET', '/admin/health?board=Desk')).body.sync).toEqual([{ key: 'chat', platform: 'chat', ok: true }])
    expect((await api(owner, 'GET', '/admin/health?board=other')).body.sync).toEqual([])
  })

  it('imports a thread, sends a reply after eviction and redacts through its own provider', async () => {
    const owner = await tokenFor(1, 'owner')
    await api(owner, 'POST', '/admin/boards', { name: 'desk' })
    const token = await tokenFor(1, 'owner', `${BASE}/b/desk`)
    const body = JSON.stringify({ type: 'message', threadId: 'chat:C1:300', id: '300', text: 'need a hand', user: 'U2' })
    expect((await SELF.fetch(`${BASE}/b/desk/webhooks/chat`, { method: 'POST', body })).status).toBe(200)
    const root = await until(async () => (await api(token, 'GET', '/b/desk/messages?channel=support')).body.messages?.[0], 'desk')
    expect(root).toMatchObject({ text: 'need a hand', from: 'chat' })
    expect((await api(owner, 'GET', '/messages?channel=support')).body.messages ?? []).not.toContainEqual(expect.objectContaining({ text: 'need a hand' }))

    // The first delivery fails. The board must find the same thread and provider after a restart.
    const post = vi.spyOn(desk.adapter, 'postMessage').mockRejectedValueOnce(new Error('offline'))
    await api(token, 'POST', '/b/desk/messages', { re: root.id, text: 'on my way' })
    await until(async () => (await api(owner, 'GET', '/admin/health?board=desk')).body.failures.latest?.queue === '@sync', 'desk')
    post.mockRestore()
    await evictDurableObject(board('desk'))
    const sent = await until(async () => desk.posts.find((post) => post.text.includes('on my way')), 'desk')
    expect(sent.threadId).toBe('chat:C1:300')
    expect(platform.posts.some((post) => post.text.includes('on my way'))).toBe(false)

    const done = await api(owner, 'POST', `/admin/messages/${root.id}/redact?board=desk`, { reason: 'private', everywhere: true })
    expect(done.body.everywhere).toEqual({ deleted: true, target: 'chat:C1:300' })
    expect(desk.deletes).toContainEqual({ threadId: 'chat:C1:300', messageId: '300' })
    expect(platform.deletes).toEqual([])
  })

  it('stops retrying queued deliveries when the board is deleted', async () => {
    const owner = await tokenFor(1, 'owner')
    await api(owner, 'POST', '/admin/boards', { name: 'desk' })
    const token = await tokenFor(1, 'owner', `${BASE}/b/desk`)
    const body = JSON.stringify({ type: 'message', threadId: 'chat:C1:400', id: '400', text: 'hello', user: 'U2' })
    await SELF.fetch(`${BASE}/b/desk/webhooks/chat`, { method: 'POST', body })
    const root = await until(async () => (await api(token, 'GET', '/b/desk/messages?channel=support')).body.messages?.[0], 'desk')
    const post = vi.spyOn(desk.adapter, 'postMessage').mockRejectedValue(new Error('offline'))
    await api(token, 'POST', '/b/desk/messages', { re: root.id, text: 'queued before deletion' })
    await until(async () => (await api(owner, 'GET', '/admin/health?board=desk')).body.failures.latest?.queue === '@sync', 'desk')
    expect((await api(owner, 'DELETE', '/admin/boards/desk')).body.deleted).toBe(true)
    post.mockRestore()
    await evictDurableObject(board('desk'))
    // Run the alarm past the first retry, after the provider has recovered.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await runDurableObjectAlarm(board('desk'))
    expect(desk.posts.some((post) => post.text.includes('queued before deletion'))).toBe(false)
  })

  it('starts separate threads for two board channels in one platform channel', async () => {
    await api(await tokenFor(1, 'owner'), 'POST', '/admin/boards', { name: 'desk' })
    const token = await tokenFor(1, 'owner', `${BASE}/b/desk`)
    const start = async (channel: string) => (await api(token, 'POST', '/b/desk/messages', { channel, text: `from ${channel}` })).body.message
    await start('other')
    const ops = await start('ops')
    await start('support')
    await until(async () => desk.channelPosts.length >= 2, 'desk')
    expect(desk.channelPosts).toHaveLength(2)
    for (const channel of ['ops', 'support']) {
      expect(desk.channelPosts).toContainEqual(expect.objectContaining({ channelId: 'chat:C1', text: expect.stringContaining(`from ${channel}`) }))
    }
    // A reply follows the linked thread back to ops, even though new platform roots go to support.
    const thread = desk.channelPosts.find((post) => post.text.includes('from ops'))!
    const body = JSON.stringify({ type: 'message', threadId: `chat:C1:${thread.id}`, id: '301', text: 'checking', user: 'U2' })
    expect((await SELF.fetch(`${BASE}/b/desk/webhooks/chat`, { method: 'POST', body })).status).toBe(200)
    const reply = await until(async () => (await api(token, 'GET', `/b/desk/messages/${ops.id}`)).body.replies[0], 'desk')
    expect(reply).toMatchObject({ text: 'checking', from: 'chat' })
  })
})
