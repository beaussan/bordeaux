// GitHub's web sign-in (spec 03), for every flow that signs a person in with it: the hosted
// inspector's and MCP's OAuth (spec 10). A flow starts it with what it needs back, held in the
// directory under the `state`; GitHub's one callback takes that back and says who signed in, and
// the flow finishes. The GitHub token is used once, to check membership, and never kept.
import { directory } from './auth.ts'
import { member, type Who } from './broker.ts'
import type { BordeauxEnv } from './env.ts'
import type { Team } from './team.ts'
import { cookie, cookies, escape, page, randomHex, redirect } from './web.ts'

/** Where GitHub sends a person back to: one URL for every board, which the App names as its callback. */
export const CALLBACK = '/inspect/callback'
/** The state this browser started a sign-in with: only it can finish that sign-in. */
const STATE_COOKIE = 'bx_signin_state'
/** How long a person has to sign in with GitHub. */
const SIGN_IN_MS = 10 * 60_000

/** What a flow needs back once the person signs in: the inspector, its board; MCP, the request it's answering. */
export type Flow = { flow: 'inspect'; board: string | null } | { flow: 'mcp'; asked: unknown }

/** Who signed in, or why no one did, for the flow that started it, with the headers that end the sign-in. */
export type SignedIn = { flow: Flow; headers: Headers } & ({ who: Who } | { error: string; status: number })

/**
 * Where GitHub sends this team's people back to, and the `state` it carries. Hosted, every team
 * shares the hub's callback (an App lists at most 10), so `state` names the team's host for the
 * hub to send them on to (spec 09, "Signing in").
 */
export function returnOf(env: BordeauxEnv, team: Team, state: string): { redirect: string; state: string } {
  if (!env.BORDEAUX_HOSTED_URL) return { redirect: `${team.url}${CALLBACK}`, state }
  return { redirect: `${new URL(env.BORDEAUX_HOSTED_URL).origin}${CALLBACK}`, state: `${new URL(team.url).host}.${state}` }
}

/** Sends the person to GitHub to sign in for `flow`, or null for a board with no GitHub App. */
export async function startSignIn(env: BordeauxEnv, team: Team, flow: Flow, headers: Headers = new Headers()): Promise<Response | null> {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return null
  const state = randomHex(16)
  await directory(env, team).holdGrant('github', state, flow, SIGN_IN_MS)
  const back = returnOf(env, team, state)
  const url = new URL('https://github.com/login/oauth/authorize')
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID)
  url.searchParams.set('redirect_uri', back.redirect)
  url.searchParams.set('state', back.state)
  headers.append('set-cookie', cookie(team, STATE_COOKIE, state, CALLBACK, SIGN_IN_MS / 1000))
  return redirect(url.toString(), headers)
}

const expired = () => page('🍷 sign-in expired', `<h1>🍷 sign-in expired</h1><p>${escape('That sign-in has expired or came from somewhere else: start it again.')}</p>`, 400)

/** GitHub's redirect back: who signed in, for the flow that this browser started, or a page saying it can't be finished. */
export async function signInCallback(request: Request, env: BordeauxEnv, team: Team): Promise<SignedIn | Response> {
  const url = new URL(request.url)
  const state = cookies(request)[STATE_COOKIE]
  if (!state || returnOf(env, team, state).state !== url.searchParams.get('state')) return expired()
  const flow = (await directory(env, team).takeGrant('github', state)) as Flow | null
  if (!flow) return expired()
  const headers = new Headers()
  headers.append('set-cookie', cookie(team, STATE_COOKIE, '', CALLBACK, 0))
  const failed = (status: number, error: string): SignedIn => ({ flow, headers, status, error })

  const code = url.searchParams.get('code')
  if (!code) return failed(403, `GitHub didn't sign you in: ${url.searchParams.get('error_description') ?? url.searchParams.get('error') ?? 'no code'}`)
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return failed(501, 'this board has no GitHub App to sign in with')
  const exchanged = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: returnOf(env, team, '').redirect }),
  })
  const answer = (await exchanged.json().catch(() => ({}))) as { access_token?: string; error_description?: string }
  if (!answer.access_token) return failed(502, `GitHub gave no token: ${answer.error_description ?? exchanged.status}`)
  // Someone outside the team may be a guest of the board they're signing in to; an MCP client's, of any (spec 11).
  const who = await member(env, fetch, team, answer.access_token, flow.flow === 'mcp' ? '' : flow.board)
  if (who instanceof Response) return failed(who.status, ((await who.json()) as { error_description: string }).error_description)
  return { flow, headers, who }
}
