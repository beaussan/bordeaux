import { channels, chatSdk } from '@vercel/board/sync-chat-sdk'
import { channels as slackChannels, githubSync, repos, slackSync } from '../src/sync/index.ts'
import type { BordeauxConfig } from '../src/worker/config.ts'
import type { BordeauxEnv } from '../src/worker/env.ts'
import { fakePlatform } from './sync-fixtures.ts'

/** A chat platform the board syncs with: what it was sent, and webhooks the tests send as it. */
export const platform = fakePlatform('chat')
export const desk = fakePlatform('chat')

/** The deployment config the tests run with: a watcher that answers anything posted in `ops`, `support` synced with the platform's C1, and Slack from secrets. */
export const testConfig = (env: BordeauxEnv): BordeauxConfig => ({
  // A credential for hooks.test's private paths, and only on wakes from the default board.
  wakeHeaders: async (url, board) =>
    url.origin === 'https://hooks.test' && url.pathname.startsWith('/private') && board.name === null
      ? { 'x-test-token': 'secret', 'x-test-board': board.url, 'X-Board-Watchers': 'ignored' }
      : undefined,
  watch: {
    // Outlasts the runner's timeout (300 ms in vitest.config.ts): it still replies once.
    slow: {
      tail: 'slow',
      run: async ({ event, board }) => {
        await new Promise((resolve) => setTimeout(resolve, 1000))
        if (event.type === 'message.posted' && event.message) await board.reply(event.message.id, { text: `slowly on ${event.message.id}` })
      },
    },
    // Fails every time: what the board keeps of its own failed runs.
    broken: {
      tail: 'broken',
      run: async () => {
        throw new Error('the broken watcher broke')
      },
    },
    pager: {
      tail: 'ops',
      run: async ({ event, board }) => {
        if (event.type === 'message.posted' && event.message) await board.reply(event.message.id, { text: `paged on ${event.message.id}` })
      },
    },
  },
  namedSync: {
    desk: {
      chat: chatSdk({
        adapter: desk.adapter,
        canStartThreads: true,
        isRoot: (thread, message) => thread.endsWith(`:${message}`),
        resolveChannel: async (name) => name === '#help-desk' ? 'C1' : name,
      }, channels({
        '#help-desk': async (sync) => {
          if (sync.direction === 'in') await sync.import('support')
          else if (sync.target !== null) await sync.deliver()
          else if (sync.channel && ['ops', 'support'].includes(sync.message.channel)) await sync.start(sync.channel)
        },
      })),
      missing: null,
    },
    help: { slack: slackSync(env, slackChannels({ '#help-desk': 'support' })) },
    alerts: { slack: slackSync({ ...env, SLACK_SIGNING_SECRET: env.SLACK_SYNC_SIGNING_SECRET }, slackChannels({ C2: 'alerts' })) },
  },
  sync: {
    // A platform thread's ID ends in its root's message ID, as Slack's do.
    chat: chatSdk({ adapter: platform.adapter, isRoot: (thread, message) => thread.endsWith(`:${message}`) }, channels({ C1: 'support' })),
    // Slack as a deployment wires it: its app's secrets (test values, test/wrangler.jsonc).
    slack: slackSync(env, slackChannels({ '#ops': 'ops-slack' })),
    // No GitHub secrets in tests: this sync is left out, and the boards work without it.
    github: githubSync(env, repos({ 'acme/web': 'prs' }), { userName: 'acme-board[bot]' }),
  },
})
