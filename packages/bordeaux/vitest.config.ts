import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'
import { issuerAnswer } from './test/issuer.ts'
import { hooksAnswer } from './test/hooks.ts'

const slackPosts: Record<string, string>[] = []

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './test/wrangler.jsonc' },
      // Nothing leaves the test runner: a board's wake of a registrant's URL is answered here, and
      // Slack's Web API as a workspace with two channels.
      miniflare: {
        // An MCP client's metadata document (spec 10) at client.test, and Claude's, and a Claude
        // organization's issuer for auto-connect (test/issuer.ts).
        // An MCP client's webhook receiver at hooks.test (test/hooks.ts).
        outboundService: async (request: Request) => {
          const hooked = await hooksAnswer(request)
          if (hooked) return hooked
          const url = new URL(request.url)
          const issued = issuerAnswer(url)
          if (issued) return issued
          if (url.href === 'https://outbound.test/slack') return Response.json(slackPosts)
          if (url.hostname === 'slack.com') {
            if (url.pathname === '/api/chat.postMessage') {
              const form = Object.fromEntries(new URLSearchParams(await request.text()))
              slackPosts.push(form)
              return Response.json({ ok: true, channel: form.channel, ts: '1700000001.000001', message: { text: form.text, user: 'UBOT' } })
            }
            if (url.pathname === '/api/conversations.list') return Response.json({ ok: true, channels: [
              { id: 'C0OPS00001', name: 'ops', is_member: true },
              { id: 'C0HELP0001', name: 'help-desk', is_member: true },
            ] })
            if (url.pathname === '/api/users.info') return Response.json({ ok: true, user: { id: 'UADA', name: 'ada', team_id: 'T1', profile: { display_name: 'ada' } } })
            return Response.json({ ok: true, user_id: 'UBOT', bot_id: 'BBOT', team_id: 'T1', messages: [] })
          }
          if (url.hostname === 'client.test' && url.pathname === '/client.json') return Response.json({ client_id: url.toString(), client_name: 'Test Code', redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'] })
          if (url.hostname === 'client.test' && url.pathname === '/null.json') return new Response('null', { headers: { 'content-type': 'application/json' } })
          if (url.hostname === 'client.test') return Response.json({ client_id: 'https://elsewhere.test/client.json', redirect_uris: ['https://elsewhere.test/cb'] })
          return new Response(null, { status: 202 })
        },
        bindings: { BORDEAUX_URL: 'https://board.test', BORDEAUX_GITHUB_ORG: 'acme', GITHUB_CLIENT_ID: 'Iv1.test', BORDEAUX_DEV: '1', BORDEAUX_RUN_TIMEOUT_MS: '300' },
      },
    }),
  ],
  // As a deployment's wrangler.config.ts aliases it (spec 06, Q7).
  resolve: { alias: { '@vercel/connect/chat': new URL('./src/sync/connect-chat.ts', import.meta.url).pathname } },
  test: { include: ['test/*.test.ts'] },
})
