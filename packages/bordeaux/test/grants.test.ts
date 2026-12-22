import { env, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { directory, personId } from '../src/worker/auth.ts'
import { envTeam } from '../src/worker/team.ts'
import { api, BASE, tokenFor } from './helpers.ts'

async function serviceToken(managerToken: string, service: string, environment = 'production') {
  const response = await SELF.fetch(`${BASE}/admin/tokens`, { method: 'POST', headers: { authorization: `Bearer ${managerToken}` }, body: JSON.stringify({ service, env: environment }) })
  return { status: response.status, body: (await response.json()) as { token: string; jti: string; sub: string } }
}

describe('service tokens', () => {
  it("let a service in as its board's own OIDC principal, with g4's reach, until revoked", async () => {
    const person = await tokenFor(10, 'ops')
    const minted = await serviceToken(person, 'www')
    expect(minted.status).toBe(201)
    const me = (await api(minted.body.token, 'GET', '/me')).body
    expect(me.principal).toBe('oidc:board.test:service:www:production')
    expect(me.can['*']).toEqual(['read', 'post', 'react', 'label', 'sync'])
    expect((await api(minted.body.token, 'POST', '/messages', { channel: 'deploys', text: 'www deployed' })).status).toBe(201)

    const revoked = await SELF.fetch(`${BASE}/admin/tokens/${minted.body.jti}`, { method: 'DELETE', headers: { authorization: `Bearer ${person}` } })
    expect(await revoked.json()).toEqual({ revoked: true })
    const after = await api(minted.body.token, 'GET', '/me')
    expect(after.status).toBe(401)
    expect(after.body.error.code).toBe('token_revoked')
  })

  it("are let in to a named board by a grant on the deployment's URL, not the board's own", async () => {
    const ops = `${BASE}/b/services`
    const person = await tokenFor(12, 'ops')
    expect((await api(person, 'POST', '/admin/boards', { name: 'services' })).status).toBe(201)
    await directory(env, envTeam(env)).setOwner(personId(12), true, Date.now() + 3_600_000)
    const owner = await tokenFor(12, 'ops', ops)
    const minted = await api(person, 'POST', '/admin/tokens', { service: 'ci', board: 'services' })
    const post = async () => (await api(minted.body.token, 'POST', '/b/services/messages', { channel: 'ci/web', text: 'green' })).status
    const grant = (issuer: string) => api(owner, 'POST', '/b/services/grants', { principals: [{ kind: 'oidc', issuer, claims: { sub: 'service:ci:production' } }], can: { 'ci/': ['read', 'post'] } })

    expect((await api(owner, 'POST', '/b/services/grants/g4/revoke', {})).status).toBe(200)
    expect((await grant(ops)).status).toBe(200)
    expect(await post()).toBe(401)
    expect((await grant(BASE)).status).toBe(200)
    expect(await post()).toBe(201)
  })

  it("are only made by someone who manages every channel", async () => {
    const person = await tokenFor(11, 'dev')
    const response = await SELF.fetch(`${BASE}/admin/tokens`, { method: 'POST', headers: { authorization: `Bearer ${person}`, 'x-board-can': 'ops=read,post' }, body: JSON.stringify({ service: 'www' }) })
    expect(response.status).toBe(403)
  })
})

describe('grants', () => {
  it("let an owner manage them after revoking everyone's, and leave the rest of the team out", async () => {
    const owner = await tokenFor(20, 'boss')
    const member = await tokenFor(21, 'member')
    await directory(env, envTeam(env)).setOwner(personId(20), true, Date.now() + 3_600_000)

    const { grants } = (await api(owner, 'GET', '/grants')).body
    expect(grants.map((grant: { id: string }) => grant.id)).toEqual(['g1', 'g2', 'g3', 'g4'])
    expect((await api(owner, 'POST', '/grants/g1/revoke', { lockMeOut: true })).status).toBe(200)

    expect((await api(member, 'POST', '/messages', { channel: 'general', text: 'hello?' })).status).toBe(403)
    const regrant = await api(owner, 'POST', '/grants', { principals: [{ kind: 'user', userId: '21' }], can: { general: ['read', 'post'] } })
    expect(regrant.status).toBe(200)
    expect((await api(member, 'POST', '/messages', { channel: 'general', text: 'hello!' })).status).toBe(201)
  })

  it('change with POST /grants/:id/update, and no longer with PATCH', async () => {
    const owner = await tokenFor(22, 'chief')
    const member = await tokenFor(23, 'newcomer')
    await directory(env, envTeam(env)).setOwner(personId(22), true, Date.now() + 3_600_000)

    const made = await api(owner, 'POST', '/grants', { principals: [{ kind: 'user', userId: '22' }], can: { releases: ['read', 'post'] } })
    expect(made.status).toBe(200)
    const id = made.body.grant.id as string
    expect((await api(member, 'POST', '/messages', { channel: 'releases', text: 'can I?' })).status).toBe(403)

    expect((await api(owner, 'PATCH', `/grants/${id}`, { add: [{ kind: 'user', userId: '23' }] })).status).toBe(404)
    const updated = await api(owner, 'POST', `/grants/${id}/update`, { add: [{ kind: 'user', userId: '23' }] })
    expect(updated.status).toBe(200)
    expect(updated.body.grant.principals).toContainEqual(expect.objectContaining({ kind: 'user', userId: '23' }))
    expect((await api(member, 'POST', '/messages', { channel: 'releases', text: 'now I can' })).status).toBe(201)
  })
})
