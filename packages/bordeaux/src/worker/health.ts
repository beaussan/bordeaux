// Whether a board's sync can reach each platform (spec 08, "Health"). Readying a
// provider signs in to its platform as upstream does on first use: Slack's `auth.test`, a
// Linear app's client-credentials token. Linear sends an app's webhooks only after its first
// token, so this check is also what turns a new deployment's Linear webhooks on. A hosted team's
// links are checked by each platform's own call instead (spec 09).
import { retried } from '../engine/reload.ts'
import { boardKey } from './backend.ts'
import { syncOf } from './boards.ts'
import { configOf, teamSyncOf, type SyncProvider } from './config.ts'
import { directory } from './auth.ts'
import type { BordeauxEnv } from './env.ts'
import { envTeam, type Team } from './team.ts'

/** The cron that runs retention on every board, daily (`triggers.crons`); any other checks sync. */
export const GC_CRON = '0 4 * * *'

/** How long one platform has to answer. */
const CHECK_MS = 10_000

export type SyncHealth = { key: string; platform: string; ok: boolean; error?: string }

type Readies = { platform?: string; ready?: () => Promise<unknown> }

/** Readies one board's providers at once and says how each went. */
export async function checkSync(sync: Record<string, SyncProvider>): Promise<SyncHealth[]> {
  return Promise.all(
    Object.entries(sync).map(async ([key, provider]) => {
      const { platform = key, ready } = provider as unknown as Readies
      if (!ready) return { key, platform, ok: true }
      return within(key, platform, ready.call(provider))
    }),
  )
}

/**
 * Whether a hosted team's sync reaches each platform it has rows for: the platform's own check
 * of the team's link, since a provider readied from a stored token doesn't fail when the token
 * does. A platform with rows and no link isn't reached at all.
 */
export async function checkTeamSync(env: BordeauxEnv, team: Team): Promise<SyncHealth[]> {
  const rows = team.sync?.rows ?? []
  const given = Object.entries(teamSyncOf(env)).filter(([key]) => rows.some((row) => row.provider === key))
  // A link the platform won't refresh again is over, though its last token may still answer.
  // Not knowing leaves each platform's own check to say.
  const refused: Record<string, string> = given.length > 0 ? await directory(env, team).syncRefused().catch(() => ({})) : {}
  return Promise.all(
    given.map(async ([key, sync]) => {
      const link = team.sync?.links[key]
      if (link === undefined) return { key, platform: key, ok: false, error: `not linked: bdx sync link ${key}` }
      if (refused[key]) return { key, platform: key, ok: false, error: refused[key] }
      return within(key, key, sync.check(link, () => directory(env, team).syncToken(key, link), rows.filter((row) => row.provider === key)))
    }),
  )
}

/** How one check went, given CHECK_MS to answer. */
async function within(key: string, platform: string, checking: Promise<unknown>): Promise<SyncHealth> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([checking, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`no answer in ${CHECK_MS / 1000} s`)), CHECK_MS)))])
    return { key, platform, ok: true }
  } catch (error) {
    return { key, platform, ok: false, error: (((error as Error)?.message || String(error)) || 'failed').slice(0, 300) }
  } finally {
    clearTimeout(timer)
  }
}

/** The Worker's cron: checks sync and logs what failed, so a revoked credential shows in the logs. */
export async function scheduledCheck(env: BordeauxEnv) {
  const team = envTeam(env)
  const check = async (name: string | null) => {
    for (const found of await checkSync(syncOf(env, team, name))) {
      if (!found.ok) console.error(`[bordeaux] ${name ? `${name}/` : ''}${found.key} sync can't reach ${found.platform}: ${found.error}`)
    }
  }
  await check(null)
  const named = configOf(env).namedSync
  if (!named) return
  for (const { name } of await directory(env, team).boards()) if (Object.hasOwn(named, name)) await check(name)
}

/** The daily cron: retention on every one of the team's boards, logging what went. */
export async function collectAll(env: BordeauxEnv, team: Team) {
  const names = [null, ...(await directory(env, team).boards()).map((board) => board.name)]
  for (const name of names) {
    try {
      const collected = await retried(() => env.BOARD.get(env.BOARD.idFromName(boardKey(team.id, name)))).gc()
      console.log(`[bordeaux] gc ${name ?? '(default)'}: ${JSON.stringify(collected)}`)
    } catch (error) {
      console.error(`[bordeaux] gc ${name ?? '(default)'} failed:`, (error as Error)?.message ?? error)
    }
  }
}
