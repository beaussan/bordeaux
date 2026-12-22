import type { SyncProvider } from '../worker/config.ts'

/** Which providers use the same Slack installation, kept off the providers and discovery. */
export const slackApps = new WeakMap<SyncProvider, { botToken: string; signingSecret: string }>()

/** How old a Slack request may be, by `X-Slack-Request-Timestamp`: Slack's own advice. */
const SLACK_REQUEST_AGE_S = 300

type SlackEnvelope = { type?: string; challenge?: string; team_id?: string; authorizations?: { team_id?: string | null }[]; event?: { type?: string; tokens?: { bot?: string[] } } }

/**
 * A Slack request's payload, if `X-Slack-Signature` is the app's v0 HMAC of
 * `v0:<timestamp>:<body>` and the timestamp is under 5 minutes old.
 */
export async function slackSigned(secret: string, headers: Headers, body: string): Promise<SlackEnvelope | null> {
  const given = /^v0=([0-9a-f]{64})$/i.exec(headers.get('x-slack-signature') ?? '')?.[1]
  const timestamp = headers.get('x-slack-request-timestamp') ?? ''
  if (!given || !/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > SLACK_REQUEST_AGE_S) return null
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`v0:${timestamp}:${body}`)))
  const expected = Uint8Array.from(given.match(/../g)!, (pair) => parseInt(pair, 16))
  if (!crypto.subtle.timingSafeEqual(mac, expected)) return null
  try {
    return JSON.parse(body) as SlackEnvelope
  } catch {
    return null
  }
}
