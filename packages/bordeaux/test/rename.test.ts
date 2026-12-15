import { env, SELF } from 'cloudflare:test'
import { boardKey } from '../src/worker/backend.ts'
import { importJWK, SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import { api, BASE, tokenFor } from './helpers.ts'
import { ISSUER, KEY } from './issuer.ts'

/** A board owner's token, on the default board or a named one. */
async function ownerFor(id: number, login: string, audience?: string) {
  const response = await SELF.fetch(`${BASE}/__dev/token`, { method: 'POST', body: JSON.stringify({ id, login, owner: true, ...(audience ? { audience } : {}) }) })
  return ((await response.json()) as { access_token: string }).access_token
}

const paths = async (token: string, prefix: string, base = '') => ((await api(token, 'GET', `${base}/channels?prefix=${encodeURIComponent(prefix)}`)).body.channels as { path: string }[]).map((channel) => channel.path)

describe('renaming a channel', () => {
  it('moves its threads and replies, and every read finds them at the new path', async () => {
    const ada = await tokenFor(301, 'ada')
    const root = (await api(ada, 'POST', '/messages', { channel: 'mv/old', text: 'a thread that moves' })).body.message
    await api(ada, 'POST', '/messages', { re: root.id, text: 'and its reply' })

    const renamed = await api(ada, 'POST', '/channels/rename', { from: 'mv/old', to: 'mv/new' })
    expect(renamed.status).toBe(200)
    expect(renamed.body.channel).toMatchObject({ path: 'mv/new', messages: 2, threads: 1 })

    expect(await paths(ada, 'mv/')).toEqual(['mv/new'])
    const thread = (await api(ada, 'GET', `/messages/${root.id}`)).body
    expect([thread.message.channel, ...thread.replies.map((reply: { channel: string }) => reply.channel)]).toEqual(['mv/new', 'mv/new'])
    expect((await api(ada, 'GET', '/threads?channel=mv/new')).body.threads.map((one: { message: { id: string } }) => one.message.id)).toEqual([root.id])
    expect((await api(ada, 'GET', '/threads?channel=mv/old')).body.threads).toEqual([])

    // A reply now lands where its thread is, and a post to the old path makes a channel there again.
    expect((await api(ada, 'POST', '/messages', { re: root.id, text: 'after' })).body.message.channel).toBe('mv/new')
    await api(ada, 'POST', '/messages', { channel: 'mv/old', text: 'a new channel at the old path' })
    expect(await paths(ada, 'mv/')).toEqual(['mv/new', 'mv/old'])
  })

  it("refuses a channel that isn't there, a path that's taken, and a malformed one", async () => {
    const ada = await tokenFor(302, 'ada')
    await api(ada, 'POST', '/channels', { path: 'no/here' })
    await api(ada, 'POST', '/channels', { path: 'no/taken' })
    const missing = await api(ada, 'POST', '/channels/rename', { from: 'no/nowhere', to: 'no/else' })
    expect([missing.status, missing.body.error.code]).toEqual([404, 'channel_not_found'])
    const taken = await api(ada, 'POST', '/channels/rename', { from: 'no/here', to: 'no/taken' })
    expect([taken.status, taken.body.error.code]).toEqual([409, 'channel_exists'])
    const malformed = await api(ada, 'POST', '/channels/rename', { from: 'no/here', to: 'Not A Channel' })
    expect([malformed.status, malformed.body.error.code]).toEqual([400, 'invalid_request'])
    expect((await api(ada, 'POST', '/channels/rename', { from: 'no/here', to: 'no/here' })).status).toBe(400)
  })

  it('needs manage where the channel is and where it goes', async () => {
    const ada = await tokenFor(303, 'ada')
    await api(ada, 'POST', '/channels', { path: 'perm/a' })
    const refused = await api(ada, 'POST', '/channels/rename', { from: 'perm/a', to: 'perm/b' }, { 'x-board-can': 'perm/a=all' })
    expect(refused.status).toBe(403)
    expect(await paths(ada, 'perm/')).toEqual(['perm/a'])
  })

  it("writes the lines that decided it at its new path, and refuses a path another grant's lines name", async () => {
    const owner = await ownerFor(304, 'boss')
    await api(owner, 'POST', '/channels', { path: 'kept/one' })
    await api(owner, 'POST', '/channels', { path: 'kept/two' })
    const line = (await api(owner, 'POST', '/grants', { principals: [{ kind: 'user', userId: '305' }], can: { 'kept/one': ['read', 'post'] } })).body.grant
    const other = (await api(owner, 'POST', '/grants', { principals: [{ kind: 'user', userId: '306' }], can: { 'kept/taken': ['read'] } })).body.grant
    await api(owner, 'POST', '/grants', { principals: [{ kind: 'user', userId: '307' }], can: { 'kept/two': ['read'] } })

    expect((await api(owner, 'POST', '/channels/rename', { from: 'kept/one', to: 'kept/moved' })).status).toBe(200)
    const grants = (await api(owner, 'GET', '/grants')).body.grants as { id: string; can: Record<string, unknown> }[]
    expect(grants.find((grant) => grant.id === line.id)?.can).toEqual({ 'kept/moved': ['read', 'post'] })

    const refused = await api(owner, 'POST', '/channels/rename', { from: 'kept/two', to: 'kept/taken' })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'channel_granted'])
    expect(refused.body.error.message).toContain(other.id)
    expect(await paths(owner, 'kept/')).toEqual(['kept/moved', 'kept/two'])
  })

  it('shows on the feed to a reader of both paths, and each post there at the path it has now', async () => {
    const ada = await tokenFor(307, 'ada')
    const root = (await api(ada, 'POST', '/messages', { channel: 'feed/old', text: 'before the rename' })).body.message
    const cursor = String(Number(root.id) - 1)
    expect((await api(ada, 'POST', '/channels/rename', { from: 'feed/old', to: 'feed/new' })).status).toBe(200)
    const { events } = (await api(ada, 'GET', `/events?after=${cursor}&all=true`)).body as { events: { type: string; payload: Record<string, unknown>; message?: { channel: string } }[] }
    const posted = events.find((event) => event.type === 'message.posted')
    expect(posted?.payload.channel).toBe('feed/new')
    expect(posted?.message?.channel).toBe('feed/new')
    expect(events.find((event) => event.type === 'channel.renamed')?.payload).toMatchObject({ from: 'feed/old', to: 'feed/new' })
  })

  it("moves a thread follower's inbox item with it", async () => {
    const ada = await tokenFor(308, 'ada')
    const bob = await tokenFor(309, 'bob')
    const root = (await api(ada, 'POST', '/messages', { channel: 'inbox/old', text: 'follow this' })).body.message
    expect((await api(bob, 'POST', '/me/inbox/follow', { thread: root.id })).status).toBeLessThan(300)
    await api(ada, 'POST', '/messages', { re: root.id, text: 'news' })
    expect((await api(ada, 'POST', '/channels/rename', { from: 'inbox/old', to: 'inbox/new' })).status).toBe(200)
    await api(ada, 'POST', '/messages', { re: root.id, text: 'more news' })
    const items = (await api(bob, 'GET', '/me/inbox')).body.items as { thread: string; unread: number; first: { channel: string } }[]
    expect(items.find((item) => item.thread === root.id)).toMatchObject({ unread: 2, first: { channel: 'inbox/new' } })
  })
})

describe('a ref to a message', () => {
  it("takes a thread's key wherever it takes a message's ID, as the thread's root", async () => {
    const ada = await tokenFor(310, 'ada')
    const root = (await api(ada, 'POST', '/messages', { channel: 'keys', text: 'a thread' })).body.message
    expect(root.thread).toMatch(/[:-]/)
    const reply = await api(ada, 'POST', '/messages', { re: root.thread, text: 'by its key' })
    expect(reply.status).toBe(201)
    expect(reply.body.message.re).toBe(root.id)
    expect((await api(ada, 'GET', `/messages/${encodeURIComponent(root.thread)}`)).body.message.id).toBe(root.id)
    // A reply's thread key is its root's, and a key that names no thread is a 404.
    const none = await api(ada, 'GET', '/messages/no-such-thread')
    expect([none.status, none.body.error.code]).toEqual([404, 'message_not_found'])
  })
})

describe('a private channel', () => {
  const BOARD = 'rename-private'
  const base = `/b/${BOARD}`
  const audience = `${BASE}${base}`

  it('keeps its access through a rename, for a reader whose access was decided before it', async () => {
    const owner = await ownerFor(320, 'boss', audience)
    const reader = await tokenFor(321, 'reader', audience)
    const outsider = await tokenFor(322, 'outsider', audience)
    expect((await api(await ownerFor(320, 'boss'), 'POST', '/admin/boards', { name: BOARD })).status).toBeLessThan(300)
    await api(owner, 'POST', `${base}/grants`, { principals: [{ kind: 'user', userId: '320' }], can: { '*': 'all' } })
    await api(owner, 'POST', `${base}/grants`, { principals: [{ kind: 'user', userId: '321' }], can: { 'priv/a': ['read', 'post'] } })
    expect((await api(owner, 'POST', `${base}/grants/g1/revoke`, { lockMeOut: true })).status).toBe(200)
    const root = (await api(owner, 'POST', `${base}/messages`, { channel: 'priv/a', text: 'for the reader only' })).body.message

    // The reader's access is worked out and kept before the rename.
    expect((await api(reader, 'GET', `${base}/messages/${root.id}`)).status).toBe(200)
    expect((await api(owner, 'POST', `${base}/channels/rename`, { from: 'priv/a', to: 'priv/b' })).status).toBe(200)

    const read = await api(reader, 'GET', `${base}/messages/${root.id}`)
    expect([read.status, read.body.message?.channel]).toEqual([200, 'priv/b'])
    expect((await api(reader, 'POST', `${base}/messages`, { re: root.id, text: 'still mine' })).status).toBe(201)
    expect((await api(outsider, 'GET', `${base}/messages/${root.id}`)).status).toBe(404)

    // A request whose access the Worker decided from the grants before the rename reaches the board
    // after it: the board decides it again, so the reader reads and writes where the channel went.
    const reader321 = { id: 'bordeaux:user:321', kind: 'person', handle: 'reader' }
    const stale = {
      principal: { ...reader321, expiresAt: null, can: { 'priv/a': ['read', 'post'] } },
      author: { actor: reader321.id, principal: reader321.id, profile: null },
      actor: { ...reader321, name: 'reader', avatar: null },
      request: true,
      renamed: 0,
    }
    const stub = env.BOARD.get(env.BOARD.idFromName(boardKey('default', BOARD)))
    const asked = (await stub.call('message', stale as never, { id: root.id }, BOARD)) as { ok: boolean; value?: { message: { channel: string } } }
    expect(asked).toMatchObject({ ok: true, value: { message: { channel: 'priv/b' } } })
    expect(await stub.call('post', stale as never, { re: root.id, text: 'decided again' }, BOARD)).toMatchObject({ ok: true })
  })
})

describe('an oidc grant', () => {
  const sign = async (aud: string, sub: string) => {
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({ sub }).setProtectedHeader({ alg: 'ES256', kid: 'test' }).setIssuer(ISSUER).setAudience(aud).setIssuedAt(now).setExpirationTime(now + 300).sign(await importJWK(KEY, 'ES256'))
  }

  it('lets in a token made out to the audience it names, and that audience only', async () => {
    const owner = await ownerFor(330, 'boss')
    const made = await api(owner, 'POST', '/grants', { principals: [{ kind: 'oidc', issuer: ISSUER, claims: { sub: 'worker-1' }, audience: 'api://board-app' }], can: { 'aud/ci': ['read', 'post'] } })
    expect(made.status).toBe(200)
    expect(made.body.grant.principals[0]).toMatchObject({ kind: 'oidc', audience: 'api://board-app' })

    expect((await api(await sign('api://board-app', 'worker-1'), 'POST', '/messages', { channel: 'aud/ci', text: 'from the app registration' })).status).toBe(201)
    expect((await api(await sign('api://elsewhere', 'worker-1'), 'POST', '/messages', { channel: 'aud/ci', text: 'from elsewhere' })).status).toBe(401)

    const explained = await api(owner, 'GET', `/grants/explain?channel=aud/ci&oidc=${encodeURIComponent(ISSUER)}&claim=sub=worker-1&audience=api://board-app`)
    expect(explained.body.can).toEqual(['read', 'post'])
  })
})
