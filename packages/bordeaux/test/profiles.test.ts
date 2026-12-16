import { env, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { boardKey } from '../src/worker/backend.ts'
import { api, tokenFor } from './helpers.ts'

const board = () => env.BOARD.get(env.BOARD.idFromName(boardKey('default', null)))

/** Resets the board's DO, as a deploy does: what it knows afterwards is what it kept. */
async function reload() {
  await runInDurableObject(board(), async (instance) => {
    ;(instance as any).env = { ...(instance as any).env, CF_VERSION_METADATA: { id: 'v1', tag: '', timestamp: '2026-11-01T00:00:00.000Z' } }
  })
  await board().call('channels', {} as never, {}, null, { id: 'v2', timestamp: '2026-11-25T00:00:00.000Z' })
  await new Promise((resolve) => setTimeout(resolve, 200))
}

const handles = (body: { actors: { handle: string }[] }) => body.actors.map((actor) => actor.handle)

describe('a profile under another', () => {
  it('writes as its own actor, is listed only by a prefix that reaches it, and leaves the board knowing the one above it', async () => {
    const token = await tokenFor(301, 'juno')
    const posted = await api(token, 'POST', '/messages', { channel: 'profiles', text: 'from a session' }, { 'x-board-profile': 'claude/812' })
    expect(posted.status).toBe(201)
    expect(posted.body.message.by).toMatchObject({ actor: 'bordeaux:user:301+claude/812', profile: 'claude/812' })

    // The list stops at the profiles directly under a principal: claude, which the board met when claude/812 wrote.
    expect(handles((await api(token, 'GET', '/actors?prefix=juno/')).body)).toEqual(['juno/claude'])
    expect(handles((await api(token, 'GET', '/actors?prefix=juno/claude/')).body)).toEqual(['juno/claude/812'])
    expect(handles((await api(token, 'GET', '/actors?handle=juno/claude/812')).body)).toEqual(['juno/claude/812'])

    // What the board met is kept: a reload still lists it.
    await reload()
    expect(handles((await api(token, 'GET', '/actors?prefix=juno/')).body)).toEqual(['juno/claude'])
  })

  it('names who a bare name could mean: whoever has it after their owner, and no profile under another', async () => {
    const token = await tokenFor(304, 'mira')
    await api(token, 'POST', '/messages', { channel: 'profiles', text: 'a session' }, { 'x-board-profile': 'scout/9' })
    await api(await tokenFor(305, 'nico'), 'POST', '/messages', { channel: 'profiles', text: 'another scout' }, { 'x-board-profile': 'scout' })
    // In any case, and never by a handle in full.
    expect(handles((await api(token, 'GET', '/actors?bare=SCOUT')).body).sort()).toEqual(['mira/scout', 'nico/scout'])
    expect(handles((await api(token, 'GET', '/actors?bare=mira/scout')).body)).toEqual([])
    // A bare mention settles on its candidates by it, the way board() asks: two scouts, so it names no one.
    const posted = (await api(token, 'POST', '/messages', { channel: 'profiles', text: 'hey @scout' })).body
    expect(posted.mentions[0].candidates.map((one: { handle: string }) => one.handle).sort()).toEqual(['mira/scout', 'nico/scout'])
  })

  it('lists actors a page at a time', async () => {
    const token = await tokenFor(302, 'kai')
    for (const name of ['a', 'b', 'c']) await api(token, 'POST', '/messages', { channel: 'profiles', text: name }, { 'x-board-profile': name })
    const first = (await api(token, 'GET', '/actors?prefix=kai/&limit=2')).body
    expect([handles(first), typeof first.next]).toEqual([['kai/a', 'kai/b'], 'string'])
    const second = (await api(token, 'GET', `/actors?prefix=kai/&limit=2&after=${first.next}`)).body
    expect([handles(second), second.next]).toEqual([['kai/c'], null])
  })
  it('shows the avatar of the profile above it when it sends none of its own', async () => {
    const token = await tokenFor(303, 'lio')
    await api(token, 'POST', '/messages', { channel: 'profiles', text: 'the agent' }, { 'x-board-profile': 'scout;avatar="https://example.com/scout.png"' })
    const me = (await api(token, 'GET', '/me', undefined, { 'x-board-profile': 'scout/7' })).body
    expect([me.actor, me.avatar]).toEqual(['bordeaux:user:303+scout/7', 'https://example.com/scout.png'])
  })
})
