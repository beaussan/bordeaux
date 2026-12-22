import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'
import { issuerAnswer } from './test/issuer.ts'
import { hooksAnswer } from './test/hooks.ts'

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './test/wrangler.jsonc' },
      // Nothing leaves the test runner: a board's wake of a registrant's URL is answered here, and
      // Slack's Web API as a workspace with nothing in it.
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
          if (url.hostname === 'slack.com') return Response.json({ ok: true, user_id: 'UBOT', bot_id: 'BBOT', team_id: 'T1', channels: [], messages: [] })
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
