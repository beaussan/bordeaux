// An MCP client's webhook receiver at hooks.test, for MCP Events' tests (spec 10, "Events"), as
// vitest.config.ts's outboundService answers it. It records every POST, which a test reads at
// `GET https://hooks.test/__log/<path>`. The path's first part says how it answers:
// `ok` echoes a challenge and takes every delivery, `fail` echoes and then answers 500, `gone`
// echoes and then answers 410, `deaf` answers 200 to all without echoing, and `loud` echoes the
// challenge inside a body too big to read. A board's wake (an empty POST to `<path>/wake`) gets
// the same answers as a delivery.
const received = new Map<string, { headers: Record<string, string>; body: string }[]>()

export async function hooksAnswer(request: Request): Promise<Response | null> {
  const url = new URL(request.url)
  if (url.hostname !== 'hooks.test') return null
  if (request.method === 'GET' && url.pathname.startsWith('/__log/')) return Response.json(received.get(url.pathname.slice('/__log'.length)) ?? [])
  const body = await request.text()
  const log = received.get(url.pathname) ?? received.set(url.pathname, []).get(url.pathname)!
  log.push({ headers: Object.fromEntries(request.headers), body })
  const kind = url.pathname.split('/')[1]
  const parsed = JSON.parse(body || '{}') as { type?: string; challenge?: string }
  if (parsed.type === 'verification') {
    if (kind === 'deaf') return new Response('ok')
    return Response.json({ challenge: parsed.challenge, ...(kind === 'loud' ? { padding: 'x'.repeat(8192) } : {}) })
  }
  if (kind === 'fail') return new Response(null, { status: 500 })
  if (kind === 'gone') return new Response(null, { status: 410 })
  return new Response(null, { status: 204 })
}
