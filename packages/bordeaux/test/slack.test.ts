import { env, SELF } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { channels, SLACK_CLIENT, slackSync } from '../src/sync/index.ts'
import { api, BASE, tokenFor } from './helpers.ts'

/** A request as Slack signs it: v0, HMAC-SHA256 of `v0:<timestamp>:<body>` under the app's signing secret. */
async function signed(body: string, secret = 'slack-test-secret') {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${timestamp}:${body}`)))
  const signature = `v0=${Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('')}`
  return { 'content-type': 'application/json', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature }
}

describe('Slack sync from secrets', () => {
  it("takes Slack's webhooks only when they're signed with the app's secret", async () => {
    const body = JSON.stringify({ type: 'url_verification', challenge: 'c-123' })
    const forged = await SELF.fetch(`${BASE}/webhooks/slack`, { method: 'POST', headers: await signed(body, 'not-the-secret'), body })
    expect(forged.status).toBe(401)
    const real = await SELF.fetch(`${BASE}/webhooks/slack`, { method: 'POST', headers: await signed(body), body })
    expect(real.status).toBe(200)
    expect(await real.text()).toContain('c-123')
  })

  it("caps the Slack client's retries and request time, as upstream does for its own adapters", () => {
    const provider = slackSync(env as never, channels({ '#ops': 'ops' })) as unknown as { transport: { adapter: { webClientOptions?: unknown } } }
    expect(provider.transport.adapter.webClientOptions).toEqual(SLACK_CLIENT)
  })

  it('lists its entry in discovery', async () => {
    const { sync } = (await (await SELF.fetch(`${BASE}/`)).json()) as { sync: { key: string }[] }
    expect(sync.map((entry) => entry.key)).toContain('slack')
  })

  it('leaves out a sync whose secrets are missing, and the board works without it', async () => {
    const answer = await SELF.fetch(`${BASE}/`)
    expect(answer.status).toBe(200)
    const { sync } = (await answer.json()) as { sync: { key: string }[] }
    expect(sync.map((entry) => entry.key)).not.toContain('github')
  })
})

it("checks a named board's Slack webhook with its own app's secret", async () => {
  await api(await tokenFor(1, 'owner'), 'POST', '/admin/boards', { name: 'alerts' })
  const body = JSON.stringify({ type: 'url_verification', challenge: 'c-456' })
  const url = `${BASE}/b/alerts/webhooks/slack`
  expect((await SELF.fetch(url, { method: 'POST', headers: await signed(body), body })).status).toBe(401)
  const headers = await signed(body, 'alerts-test-secret')
  expect((await SELF.fetch(`${BASE}/webhooks/slack`, { method: 'POST', headers, body })).status).toBe(401)
  expect(await (await SELF.fetch(url, { method: 'POST', headers, body })).text()).toContain('c-456')
})

describe('one Slack app for several boards', () => {
  const events = async (payload: unknown, secret?: string) => {
    const body = JSON.stringify(payload)
    return SELF.fetch(`${BASE}/__bordeaux/slack/events`, { method: 'POST', headers: await signed(body, secret), body })
  }

  it('answers one signed challenge and rejects another app', async () => {
    const check = { type: 'url_verification', challenge: 'shared' }
    expect((await events(check, 'alerts-test-secret')).status).toBe(401)
    expect(await (await events(check)).json()).toEqual({ challenge: 'shared' })
  })

  it('keeps messages on the board that maps the Slack channel, even on redelivery', async () => {
    const owner = await tokenFor(1, 'owner')
    // This board uses a different app. Sending it the shared event would fail verification.
    await api(owner, 'POST', '/admin/boards', { name: 'alerts' })
    const send = async (channel: string, text: string, id: number) => {
      const ts = `1700000000.00000${id}`
      const response = await events({
        type: 'event_callback', event_id: `Ev${id}`, team_id: 'T1', api_app_id: 'A0SLACK',
        event: { type: 'message', channel, channel_type: 'channel', user: 'UADA', text, ts, event_ts: ts, team: 'T1' },
      })
      expect(response.status).toBe(200)
    }
    await send('C0HELP0001', 'before creation', 4)
    await api(owner, 'POST', '/admin/boards', { name: 'help' })
    const help = await tokenFor(1, 'owner', `${BASE}/b/help`)
    await send('C0HELP0001', 'need help', 1)
    await send('C0HELP0001', 'need help', 1)
    await send('C0OPS00001', 'ops only', 2)
    await send('C0OTHER001', 'unmapped', 3)
    const messages = async (token: string, base: string, channel: string) =>
      ((await api(token, 'GET', `${base}/messages?channel=${channel}`)).body.messages ?? []).map((m: { text: string }) => m.text)
    await vi.waitFor(async () => {
      expect(await messages(help, '/b/help', 'support')).toEqual(['need help'])
      expect(await messages(owner, '', 'ops-slack')).toEqual(['ops only'])
    }, { timeout: 3000 })
    expect(await messages(owner, '', 'support')).toEqual([])
    expect(await messages(help, '/b/help', 'ops-slack')).toEqual([])

    const root = (await api(help, 'GET', '/b/help/messages?channel=support')).body.messages[0]
    await api(help, 'POST', '/b/help/messages', { re: root.id, text: 'on it' })
    await vi.waitFor(async () => {
      const sent = await (await fetch('https://outbound.test/slack')).json() as Record<string, string>[]
      const reply = sent.find((post) => (post.markdown_text ?? post.text)?.includes('on it'))
      expect(reply).toMatchObject({ channel: 'C0HELP0001', thread_ts: '1700000000.000001' })
    }, { timeout: 3000 })
  })
})
