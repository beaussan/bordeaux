import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const BDX = join(import.meta.dirname, '../../src/cli/bdx.ts')
const CONFIG = mkdtempSync(join(tmpdir(), 'bdx-'))
afterAll(() => rmSync(CONFIG, { recursive: true, force: true }))

/** Runs bdx with no sign-in and no board, as a person who just installed it, or with the sign-in in `config`. */
function bdx(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return bdxIn(CONFIG, ...args)
}

function bdxIn(config: string, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return bdxWith({}, config, ...args)
}

/** As `bdxIn`, with variables a person exported: `BOARD_TOKEN`, say. */
function bdxWith(set: Record<string, string>, config: string, ...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: config }
  for (const name of ['BOARD_URL', 'BOARD_TOKEN', 'BOARD_NAME', 'BOARD_PROFILE', 'BOARD_AVATAR']) delete env[name]
  Object.assign(env, set)
  return new Promise((resolve) => {
    execFile(process.execPath, [BDX, ...args], { env, timeout: 15_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    )
  })
}

describe('bdx --help on bordeaux’s own commands', () => {
  it('shows login’s usage instead of signing in to a board called --help', async () => {
    for (const flag of ['--help', '-h']) {
      const run = await bdx('login', flag)
      expect(run).toMatchObject({ code: 0, stderr: '' })
      expect(run.stdout).toBe('usage:\n  bdx login <url>  sign in with GitHub\n')
    }
  })

  it('answers without a sign-in, in 80 columns, for each command bdx --help lists as bordeaux’s', async () => {
    const help = (await bdx('--help')).stdout
    const section = help.slice(help.indexOf('bordeaux:\n'), help.indexOf("board commands (upstream's"))
    // grants is upstream's, with bordeaux's flags added, and sync is upstream's but for add, rm,
    // list, and link: their help is upstream's, and sync's own is below.
    const commands = [...new Set([...section.matchAll(/^ {2}([a-z-]+)/gm)].map(([, command]) => command!))].filter((command) => command !== 'grants' && command !== 'sync')
    expect(commands).toContain('tokens')
    for (const command of commands) {
      const run = await bdx(command, '--help')
      expect(run, command).toMatchObject({ code: 0, stderr: '' })
      expect(run.stdout, command).toMatch(new RegExp(`^usage:\\n  bdx ${command} `))
      for (const line of run.stdout.split('\n')) expect(line.length, `${command}: ${line}`).toBeLessThanOrEqual(80)
    }
    const tokens = await bdx('tokens', '--help')
    expect(tokens.stdout).toContain('bdx tokens create --service <name>')
    expect(tokens.stdout).toContain('bdx tokens list | revoke <id>')
  })

  it('finds the command after a flag’s value', async () => {
    for (const args of [['--name', 'ops', 'gc', '--help'], ['--url', 'https://board.example', 'health', '--help']]) {
      const run = await bdx(...args)
      expect(run, args.join(' ')).toMatchObject({ code: 0, stderr: '' })
      expect(run.stdout, args.join(' ')).toMatch(new RegExp(`^usage:\\n  bdx ${args[2]} `))
    }
  })

  it('leaves upstream’s commands to upstream’s help', async () => {
    const run = await bdx('grants', '--help')
    expect(run.code).toBe(0)
    expect(run.stdout).toContain("board commands (upstream's, unchanged):")
  })

  it('answers sync add, rm, list, and link itself, and leaves sync <id> to upstream', async () => {
    for (const action of ['add', 'rm', 'list', 'link']) {
      const run = await bdx('sync', action, '--help')
      expect(run, action).toMatchObject({ code: 0, stderr: '' })
      expect(run.stdout, action).toContain('bdx sync add github <repo> <channel>')
      expect(run.stdout, action).toContain('bdx sync add linear <team> <channel>')
      expect(run.stdout, action).toContain('bdx sync add slack <chan> <channel>')
      for (const line of run.stdout.split('\n')) expect(line.length, `${action}: ${line}`).toBeLessThanOrEqual(80)
    }
    const upstream = await bdx('sync', '--help')
    expect(upstream.code).toBe(0)
    expect(upstream.stdout).not.toContain('bdx sync add github')
    expect(upstream.stdout).toContain('list where a thread is synced')
  })
})

describe('bdx login', () => {
  it('says a URL it was given isn’t a board’s, with no stack trace', async () => {
    for (const given of ['not-a-url', 'ftp://board.example']) {
      const run = await bdx('login', given)
      expect(run).toMatchObject({ code: 1, stdout: '' })
      expect(run.stderr).toBe(`bdx: ${given} isn't a board's URL: bdx login https://<board>\n`)
    }
  })

  it('takes the board from --url, as every other command does', async () => {
    const run = await bdx('login', '--url', 'not-a-url')
    expect(run).toMatchObject({ code: 1, stdout: '' })
    expect(run.stderr).toBe("bdx: not-a-url isn't a board's URL: bdx login https://<board>\n")
  })
})

describe('bdx health', () => {
  it('exits 1 for a failed named sync with or without --json', async () => {
    const health = {
      board: 'desk', queues: [], dead: { count: 0 }, failures: {}, timers: { count: 0, late: 0 }, version: null,
      sync: [{ key: 'slack', platform: 'slack', ok: false, error: 'offline' }],
    }
    const board = createServer((request, response) => {
      response.writeHead(request.url === '/admin/health?board=desk' ? 200 : 404, { 'content-type': 'application/json' })
      response.end(JSON.stringify(health))
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    const config = mkdtempSync(join(tmpdir(), 'bdx-signed-'))
    mkdirSync(join(config, 'bordeaux'))
    const tokens = { [url]: { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens } } }))
    try {
      const text = await bdxIn(config, 'health', '--name', 'desk')
      expect(text.stdout).toContain('offline')
      expect(text.code).toBe(1)
      const json = await bdxIn(config, 'health', '--name', 'desk', '--json')
      expect(JSON.parse(json.stdout)).toEqual(health)
      expect(json.code).toBe(1)
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })
})

describe('bdx sync add slack', () => {
  it('sends a Slack channel by ID as it is, and by name with the # a shell would take for a comment', async () => {
    const sent: { method: string; path: string; body: string }[] = []
    const board = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        sent.push({ method: request.method!, path: request.url!, body })
        response.writeHead(request.method === 'POST' ? 201 : 200, { 'content-type': 'application/json' })
        response.end(JSON.stringify(request.method === 'POST' ? { created: true, linked: true } : { removed: true }))
      })
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    // A sign-in, as bdx login keeps it, with an access token that's good for an hour.
    const config = mkdtempSync(join(tmpdir(), 'bdx-signed-'))
    mkdirSync(join(config, 'bordeaux'))
    const tokens = { [url]: { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens } } }))
    try {
      const named = await bdxIn(config, 'sync', 'add', 'slack', 'support', 'help')
      expect(named).toMatchObject({ code: 0, stderr: 'syncing #support into help\n' })
      const byId = await bdxIn(config, 'sync', 'add', 'slack', 'C0ABCDEFGH', 'help', '--mirror')
      expect(byId).toMatchObject({ code: 0, stderr: 'syncing C0ABCDEFGH with help\n' })
      expect((await bdxIn(config, 'sync', 'rm', 'slack', 'support')).code).toBe(0)
      expect(sent.map(({ method, path, body }) => ({ method, path, body: body && JSON.parse(body) }))).toEqual([
        { method: 'POST', path: '/admin/sync', body: { provider: 'slack', external: '#support', channel: 'help', direction: 'into' } },
        { method: 'POST', path: '/admin/sync', body: { provider: 'slack', external: 'C0ABCDEFGH', channel: 'help', direction: 'mirror' } },
        { method: 'DELETE', path: '/admin/sync?provider=slack&external=%23support', body: '' },
      ])
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })
})

describe('bdx sync list', () => {
  it("says which linked platform stopped syncing, and how to link it again", async () => {
    const board = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        sync: [{ provider: 'linear', external: 'ENG', channel: 'eng', direction: 'mirror' }, { provider: 'github', external: 'acme/web', channel: 'prs', direction: 'into' }],
        providers: [
          { provider: 'github', linked: true, install: 'https://github.com/apps/bordeaux-ai-sync/installations/new' },
          { provider: 'linear', linked: true, refused: 'Linear refused the refresh token: bdx sync link linear' },
        ],
      }))
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    const config = mkdtempSync(join(tmpdir(), 'bdx-signed-'))
    mkdirSync(join(config, 'bordeaux'))
    const tokens = { [url]: { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens } } }))
    try {
      const run = await bdxIn(config, 'sync', 'list')
      expect(run.code).toBe(0)
      expect(run.stdout).toContain('linear  ENG')
      expect(run.stderr).toBe('linear stopped syncing: Linear refused the refresh token: bdx sync link linear\n')
      for (const line of run.stderr.split('\n')) expect(line.length).toBeLessThanOrEqual(80)
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })
})

describe('bdx whoami', () => {
  it('says a token from bdx login came from bdx login, and one you exported came from BOARD_TOKEN', async () => {
    const sent: { authorization?: string; profile?: string }[] = []
    const board = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      // Discovery, which upstream's whoami reads too.
      if (request.url !== '/me') return void response.end(JSON.stringify({ url: `http://${request.headers.host}`, audience: `http://${request.headers.host}`, project_id: null }))
      sent.push({ authorization: request.headers.authorization, profile: request.headers['x-board-profile'] as string | undefined })
      response.end(JSON.stringify({
        actor: 'github:1', principal: 'github:1', kind: 'user', handle: 'ada', name: 'Ada', avatar: null, profile: null,
        expiresAt: new Date(Date.now() + 90.5 * 60_000).toISOString(),
        can: { 'ci/': ['read', 'post'], '*': ['read'] },
      }))
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    const config = mkdtempSync(join(tmpdir(), 'bdx-signed-'))
    mkdirSync(join(config, 'bordeaux'))
    const tokens = { [url]: { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens } } }))
    const rows = (source: string) => ['Ada (github:1)', `board   ${url}`, `source  ${source}`, 'token   expires in 1h 30m', 'can     ci/  read post', '        *    read', ''].join('\n')
    try {
      const signedIn = await bdxIn(config, 'whoami')
      expect(signedIn).toEqual({ code: 0, stdout: rows('bdx login'), stderr: '' })
      const exported = await bdxWith({ BOARD_TOKEN: 'test-exported' }, config, 'whoami')
      expect(exported).toEqual({ code: 0, stdout: rows('BOARD_TOKEN'), stderr: '' })
      const json = await bdxIn(config, 'whoami', '--json')
      expect(json.code).toBe(0)
      expect(JSON.parse(json.stdout)).toMatchObject({ actor: 'github:1', name: 'Ada', board: url, source: 'bdx login', can: { 'ci/': ['read', 'post'] } })
      expect((await bdxIn(config, 'whoami', '--as', 'claude')).code).toBe(0)
      expect(sent).toEqual([
        { authorization: 'Bearer test-access' },
        { authorization: 'Bearer test-exported' },
        { authorization: 'Bearer test-access' },
        { authorization: 'Bearer test-access', profile: 'claude' },
      ])
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })

  it('names a profile under another by its path, as upstream 0.80.0 does', async () => {
    const board = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url !== '/me') return void response.end(JSON.stringify({ url: `http://${request.headers.host}`, audience: `http://${request.headers.host}`, project_id: null }))
      response.end(JSON.stringify({
        actor: 'github:1+claude/812', principal: 'github:1', kind: 'agent', handle: 'ada/claude/812', name: 'claude', avatar: null, profile: 'claude/812',
        via: { name: 'ada', environment: null },
        expiresAt: new Date(Date.now() + 90.5 * 60_000).toISOString(),
        can: { '*': ['read'] },
      }))
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    const config = mkdtempSync(join(tmpdir(), 'bdx-profile-'))
    mkdirSync(join(config, 'bordeaux'))
    const tokens = { [url]: { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() } }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens } } }))
    try {
      const shown = await bdxIn(config, 'whoami', '--as', 'claude/812')
      expect(shown.code).toBe(0)
      expect(shown.stdout.split('\n')[0]).toBe('claude/812 via ada (github:1+claude/812)')
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })
})

describe('bdx grants create --service', () => {
  it('names the deployment as the issuer, on a named board too', async () => {
    const sent: { method: string; path: string; body: unknown }[] = []
    const board = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'application/json' })
        const named = request.url!.startsWith('/b/design') ? '/b/design' : ''
        const url = `http://${request.headers.host}${named}`
        if (request.method !== 'POST') return void response.end(JSON.stringify({ url, audience: url, project_id: null }))
        const asked = JSON.parse(body) as { principals: unknown; can: unknown }
        sent.push({ method: request.method, path: request.url!, body: asked })
        response.end(JSON.stringify({ grant: { id: 'g5', ...asked, by: null, at: null } }))
      })
    })
    await new Promise<void>((resolve) => board.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
    const config = mkdtempSync(join(tmpdir(), 'bdx-grants-'))
    mkdirSync(join(config, 'bordeaux'))
    const token = { access_token: 'test-access', expires_at: new Date(Date.now() + 3_600_000).toISOString() }
    writeFileSync(join(config, 'bordeaux', 'credentials.json'), JSON.stringify({ current: url, boards: { [url]: { refresh_token: 'test-refresh', tokens: { [url]: token, [`${url}/b/design`]: token } } } }))
    const create = ['grants', 'create', '--service', 'ci', '--env', 'production', '--can', 'ci/=read,post']
    try {
      for (const run of [await bdxIn(config, ...create), await bdxIn(config, ...create, '--name', 'design'), await bdxWith({ BOARD_URL: `${url}/b/design` }, config, ...create)]) {
        expect(run).toMatchObject({ code: 0, stderr: '' })
      }
      const grant = { principals: [{ kind: 'oidc', issuer: url, claims: { sub: 'service:ci:production' } }], can: { 'ci/': ['read', 'post'] } }
      expect(sent).toEqual([
        { method: 'POST', path: '/grants', body: grant },
        { method: 'POST', path: '/b/design/grants', body: grant },
        { method: 'POST', path: '/b/design/grants', body: grant },
      ])
    } finally {
      board.close()
      rmSync(config, { recursive: true, force: true })
    }
  })
})
