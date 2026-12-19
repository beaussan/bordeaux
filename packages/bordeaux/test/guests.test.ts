import { env, runDurableObjectAlarm, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { broker } from '../src/worker/broker.ts'
import { boardKey } from '../src/worker/backend.ts'
import { envTeam } from '../src/worker/team.ts'
import { directory } from '../src/worker/auth.ts'
import { api, BASE, tokenFor } from './helpers.ts'

// Guest boards (spec 11): someone outside the team's GitHub org, invited to one named board, signs
// in with GitHub and may read, post, react, and label there, and nothing else anywhere.

/** GitHub, faked at the process boundary: the person signing in is `cust` (77), who isn't in acme. */
function fakeGitHub() {
  return (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'gho_secret', token_type: 'bearer' })
    if (url === 'https://api.github.com/user') return Response.json({ id: 77, login: 'cust' })
    if (url === 'https://api.github.com/user/memberships/orgs/acme') return Response.json({ message: 'Not Found' }, { status: 404 })
    return new Response('unexpected', { status: 500 })
  }) as typeof fetch
}

const DEVICE = 'urn:ietf:params:oauth:grant-type:device_code'
const token = (body: Record<string, unknown>) =>
  broker(new Request(`${BASE}/auth/token`, { method: 'POST', body: JSON.stringify(body) }), env, envTeam(env), fakeGitHub())

/** A named board with the team's member `ada` (50) in it, and whatever guests a test invites. */
async function boardWithGuests(name: string) {
  const ada = await tokenFor(50, 'ada')
  expect((await api(ada, 'POST', '/admin/boards', { name })).status).toBe(201)
  const invite = (id: number, login: string, can?: string) => api(ada, 'POST', `/admin/guests?board=${name}`, { id, login, ...(can ? { can } : {}) })
  return { ada, adaHere: await tokenFor(50, 'ada', `${BASE}/b/${name}`), invite }
}

/** A guest's GitHub sign-in, through the device flow, for the board at `audience`. */
async function signIn(audience?: string) {
  const response = await token({ grant_type: DEVICE, device_code: 'dc', ...(audience ? { audience } : {}) })
  return { status: response.status, body: (await response.json()) as any }
}

describe('guests (spec 11)', () => {
  it("signs in someone outside the org to the one board they're invited to, and no other", async () => {
    const { invite } = await boardWithGuests('acme-shared')
    // Not invited yet: refused, as a non-member is.
    expect((await signIn(`${BASE}/b/acme-shared`)).body.error).toBe('access_denied')

    expect((await invite(77, 'cust')).status).toBe(201)
    // Invited to acme-shared, but asking for the default board or none.
    expect((await signIn(BASE)).status).toBe(403)
    expect((await signIn()).status).toBe(403)

    const signed = await signIn(`${BASE}/b/acme-shared`)
    expect(signed.status).toBe(200)
    expect(JSON.stringify(signed.body)).not.toContain('gho_secret')
    const guest = signed.body.access_token as string
    expect((await api(guest, 'GET', '/b/acme-shared/me')).body).toMatchObject({ principal: 'bordeaux:user:77', handle: 'cust', kind: 'person' })

    // Its token reaches no other board, and no admin route.
    await api(await tokenFor(50, 'ada'), 'POST', '/admin/boards', { name: 'internal' })
    expect((await api(guest, 'GET', '/me')).status).toBe(403)
    expect((await api(guest, 'GET', '/b/internal/me')).status).toBe(403)
    expect((await api(guest, 'GET', '/admin/boards')).status).toBe(403)
  })

  it('lets a guest read, post, react, and label, and never manage or sync, whatever they send', async () => {
    const { adaHere, invite } = await boardWithGuests('acme-perms')
    await invite(78, 'cust2')
    const guest = ((await (await SELF.fetch(`${BASE}/__dev/token`, { method: 'POST', body: JSON.stringify({ id: 78, login: 'cust2', guest: 'acme-perms' }) })).json()) as { access_token: string }).access_token

    const me = await api(guest, 'GET', '/b/acme-perms/me')
    expect(me.body.can).toEqual({ '*': ['read', 'post', 'react', 'label'] })
    // Asking for more gets no more: the board takes the narrower of the two.
    const asked = await api(guest, 'GET', '/b/acme-perms/me', undefined, { 'x-board-can': '*=all' })
    expect(asked.body.can).toEqual({ '*': ['read', 'post', 'react', 'label'] })
    // Asking for less gets less.
    expect((await api(guest, 'GET', '/b/acme-perms/me', undefined, { 'x-board-can': '*=read' })).body.can).toEqual({ '*': ['read'] })

    const posted = await api(guest, 'POST', '/b/acme-perms/messages', { channel: 'support', text: 'our deploy is stuck' })
    expect(posted.status).toBe(201)
    const reply = await api(adaHere, 'POST', '/b/acme-perms/messages', { re: posted.body.message.id, text: 'looking' })
    expect(reply.status).toBe(201)
    expect((await api(guest, 'GET', `/b/acme-perms/messages/${posted.body.message.id}`)).body.replies.map((m: { text: string }) => m.text)).toEqual(['looking'])

    // No grant changes: that's manage.
    const granted = await api(guest, 'POST', '/b/acme-perms/grants', { principals: [{ kind: 'user', userId: '78' }], can: { '*': 'all' } })
    expect(granted.status).toBe(403)
    // No deleting what a member wrote.
    expect((await api(guest, 'POST', `/b/acme-perms/messages/${reply.body.message.id}/delete`)).status).toBe(403)
  })

  it('hides a private channel from a guest it does not name', async () => {
    const { adaHere, invite } = await boardWithGuests('acme-private')
    await invite(79, 'cust3')
    const guest = ((await (await SELF.fetch(`${BASE}/__dev/token`, { method: 'POST', body: JSON.stringify({ id: 79, login: 'cust3', guest: 'acme-private' }) })).json()) as { access_token: string }).access_token
    expect((await api(adaHere, 'POST', '/b/acme-private/grants', { principals: [{ kind: 'user', userId: '50' }], can: { internal: 'all' } })).status).toBe(200)
    expect((await api(adaHere, 'POST', '/b/acme-private/grants', { principals: [{ kind: 'everyone' }], can: { internal: [] } })).status).toBe(200)
    const secret = await api(adaHere, 'POST', '/b/acme-private/messages', { channel: 'internal', text: 'their renewal is at risk' })
    expect(secret.status).toBe(201)
    await api(adaHere, 'POST', '/b/acme-private/messages', { channel: 'shared', text: 'welcome' })

    const channels = (await api(guest, 'GET', '/b/acme-private/channels')).body.channels.map((c: { path: string }) => c.path)
    expect(channels).toContain('shared')
    expect(channels).not.toContain('internal')
    expect((await api(guest, 'GET', `/b/acme-private/messages/${secret.body.message.id}`)).status).toBe(404)
  })

  it('cuts a removed guest off on their next request, and their sign-in renews no more', async () => {
    const { ada, invite } = await boardWithGuests('acme-rm')
    await invite(77, 'cust')
    const signed = await signIn(`${BASE}/b/acme-rm`)
    expect(signed.status).toBe(200)
    expect((await api(signed.body.access_token, 'GET', '/b/acme-rm/me')).status).toBe(200)

    const listed = await api(ada, 'GET', '/admin/guests?board=acme-rm')
    expect(listed.body.guests.map((g: { login: string; can: string }) => [g.login, g.can])).toEqual([['cust', '*=read,post,react,label']])
    // What they scheduled before they were removed ends with them: it would send as any person could.
    const scheduled = await api(signed.body.access_token, 'POST', '/b/acme-rm/schedules', { channel: 'support', text: 'later', in: '1h' })
    expect(scheduled.status).toBe(201)
    expect((await api(ada, 'DELETE', '/admin/guests/77?board=acme-rm')).body).toMatchObject({ removed: true, schedules_ended: 1 })
    const adaHere = await tokenFor(50, 'ada', `${BASE}/b/acme-rm`)
    expect((await api(adaHere, 'GET', '/b/acme-rm/schedules')).body.schedules.map((s: { id: string }) => s.id)).not.toContain(scheduled.body.schedule.id)

    const after = await api(signed.body.access_token, 'GET', '/b/acme-rm/me')
    expect(after.status).toBe(401)
    expect(after.body.error.code).toBe('guest_removed')
    const renewed = await token({ grant_type: 'refresh_token', refresh_token: signed.body.refresh_token, audience: `${BASE}/b/acme-rm` })
    expect(renewed.status).toBe(401)

    // Let in again, they sign in again: what they held before stays ended. A token's iat is in
    // seconds, so the invitation comes a second after it.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    expect((await invite(77, 'cust')).status).toBe(201)
    expect((await api(signed.body.access_token, 'GET', '/b/acme-rm/me')).status).toBe(401)
    const again = await signIn(`${BASE}/b/acme-rm`)
    expect((await api(again.body.access_token, 'GET', '/b/acme-rm/me')).status).toBe(200)
  })

  it("sends a guest's schedule with what their invitation allows when it's due", async () => {
    const { ada, invite } = await boardWithGuests('acme-later')
    await invite(77, 'cust')
    const signed = await signIn(`${BASE}/b/acme-later`)
    const at = new Date(Date.now() + 1500).toISOString()
    const made = await api(signed.body.access_token, 'POST', '/b/acme-later/schedules', { channel: 'support', text: 'soon', at })
    expect(made.status).toBe(201)
    // Narrowed to reading before it's due: it doesn't post.
    expect((await invite(77, 'cust', '*=read')).status).toBe(200)
    const adaHere = await tokenFor(50, 'ada', `${BASE}/b/acme-later`)
    const stub = env.BOARD.get(env.BOARD.idFromName(boardKey('default', 'acme-later')))
    let found: { state: string } | undefined
    for (const deadline = Date.now() + 5000; Date.now() < deadline && (!found || found.state === 'pending'); ) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await runDurableObjectAlarm(stub)
      found = (await api(adaHere, 'GET', '/b/acme-later/schedules?all=true')).body.schedules.find((s: { id: string }) => s.id === made.body.schedule.id)
    }
    expect(found).toMatchObject({ state: 'canceled', sent: 0 })
  })

  it("never sends what a guest scheduled before they were removed, even once they're let in again", async () => {
    const { invite } = await boardWithGuests('acme-again')
    await invite(77, 'cust')
    const signed = await signIn(`${BASE}/b/acme-again`)
    const made = await api(signed.body.access_token, 'POST', '/b/acme-again/schedules', { channel: 'support', text: 'stale', at: new Date(Date.now() + 1500).toISOString() })
    expect(made.status).toBe(201)
    // Removed as if the admin route's sweep had failed, then let in again before it's due.
    expect(await directory(env, envTeam(env)).removeGuest('acme-again', '77')).toBe(true)
    expect((await invite(77, 'cust')).status).toBe(201)
    const adaHere = await tokenFor(50, 'ada', `${BASE}/b/acme-again`)
    const stub = env.BOARD.get(env.BOARD.idFromName(boardKey('default', 'acme-again')))
    let found: { state: string } | undefined
    for (const deadline = Date.now() + 5000; Date.now() < deadline && (!found || found.state === 'pending'); ) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await runDurableObjectAlarm(stub)
      found = (await api(adaHere, 'GET', '/b/acme-again/schedules?all=true')).body.schedules.find((s: { id: string }) => s.id === made.body.schedule.id)
    }
    expect(found).toMatchObject({ state: 'canceled', sent: 0 })
  })

  it("renews a guest's sign-in for their board, and refuses another board without spending it", async () => {
    const { invite } = await boardWithGuests('acme-renew')
    await invite(77, 'cust')
    const signed = await signIn(`${BASE}/b/acme-renew`)

    const elsewhere = await token({ grant_type: 'refresh_token', refresh_token: signed.body.refresh_token, audience: BASE })
    expect(elsewhere.status).toBe(400)
    expect(await elsewhere.json()).toMatchObject({ error: 'invalid_target' })

    const here = await token({ grant_type: 'refresh_token', refresh_token: signed.body.refresh_token, audience: `${BASE}/b/acme-renew` })
    expect(here.status).toBe(200)
    expect((await api(((await here.json()) as { access_token: string }).access_token, 'GET', '/b/acme-renew/me')).status).toBe(200)
  })

  it("keeps a guest's invitation to a named board, and to what a guest may have", async () => {
    const { ada, invite } = await boardWithGuests('acme-rules')
    expect((await api(ada, 'POST', '/admin/guests', { id: 77, login: 'cust' })).body.error.code).toBe('invalid_request')
    expect((await invite(77, 'cust', '*=manage')).body.error.message).toMatch(/a guest can't have manage/)
    expect((await invite(77, 'cust', '*=read,sync')).body.error.message).toMatch(/a guest can't have sync/)
    expect((await invite(77, 'cust', 'support=read,post;*=read')).body.guest.can).toBe('*=read;support=read,post')
    expect((await api(ada, 'GET', '/admin/guests?board=nowhere')).body.error.code).toBe('no_board')
  })

  it("reaches a guest's board through MCP, and no other", async () => {
    const { ada, invite } = await boardWithGuests('acme-mcp')
    await invite(80, 'cust4')
    const mcp = ((await (await SELF.fetch(`${BASE}/__dev/token`, { method: 'POST', body: JSON.stringify({ id: 80, login: 'cust4', guest: '', audience: `${BASE}/mcp` }) })).json()) as { access_token: string }).access_token
    const rpc = async (method: string, params: Record<string, unknown>) =>
      (await (await SELF.fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${mcp}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json()) as any
    const call = async (name: string, args: Record<string, unknown>) => (await rpc('tools/call', { name, arguments: args })).result

    expect((await call('get_board_identity', { as: 'claude' })).structuredContent.error.code).toBe('no_board')
    expect((await call('get_board_identity', { as: 'claude', boardName: 'internal-mcp' })).structuredContent.error.code).toBe('no_board')
    const here = await call('get_board_identity', { as: 'claude', boardName: 'acme-mcp' })
    expect(here.isError).toBeFalsy()
    // The call carries the guest's cap: g1 would give a person manage.
    expect(here.structuredContent.can).toEqual({ '*': ['read', 'post', 'react', 'label'] })
    const posted = await call('start_board_thread', { as: 'claude', boardName: 'acme-mcp', channel: 'support', text: 'from my agent' })
    expect(posted.isError).toBeFalsy()
    expect((await rpc('events/subscribe', {})).error).toBeDefined()

    // Let in to another board a second or more after signing in: the same sign-in reaches it.
    await new Promise((resolve) => setTimeout(resolve, 1100))
    await api(ada, 'POST', '/admin/boards', { name: 'acme-mcp2' })
    await api(ada, 'POST', '/admin/guests?board=acme-mcp2', { id: 80, login: 'cust4' })
    expect((await call('get_board_identity', { as: 'claude', boardName: 'acme-mcp2' })).isError).toBeFalsy()
  })
})
