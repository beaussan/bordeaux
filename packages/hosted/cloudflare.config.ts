// Dosu's hosted bordeaux (spec 09): one Worker for every team, the hub at board.dosu.ai and each
// team at <login>.board.dosu.ai. Setting it up, and its secrets, are in docs/hosted.md.
// Secrets (`cf workers secrets update <NAME>`): GITHUB_PRIVATE_KEY, GITHUB_CLIENT_SECRET,
// GITHUB_WEBHOOK_SECRET, and for sync GITHUB_SYNC_PRIVATE_KEY, GITHUB_SYNC_WEBHOOK_SECRET,
// LINEAR_SYNC_CLIENT_SECRET, LINEAR_SYNC_WEBHOOK_SECRET, BORDEAUX_SYNC_KEY,
// SLACK_SYNC_CLIENT_SECRET, SLACK_SYNC_SIGNING_SECRET.
// Locally, hosted mode runs from packages/bordeaux (`cf dev --mode hosted`), where every team's
// host reaches the dev server.
import { bindings, defineConfig, exports, triggers } from 'cf/config'

const name = 'bordeaux-hosted'
const object = (exportName: string) => bindings.durableObject({ worker: name, exportName })

export default defineConfig({
  worker: {
    name,
    compatibilityDate: '2026-08-01',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint: 'src/index.ts',
    // A board is reachable only at its team's host: never at the Worker's own workers.dev URL.
    workersDev: false,
    previewUrls: false,
    // Workers Logs, kept 7 days, and Workers Issues, which groups errors and alerts on them
    // (docs/hosted.md, step 6). Every failure the Worker handles is a console.error, so Issues sees it.
    observability: { enabled: true },
    // Upstream's prebuilt inspector page, served at /inspect by the Worker (never straight from
    // assets). Its directory is in wrangler.config.ts.
    assets: { runWorkerFirst: true },
    triggers: [
      // Every team's host, through one wildcard certificate (Advanced Certificate Manager). Workers
      // Custom Domains can't be wildcards, so these are routes on the dosu.ai zone.
      triggers.fetch({ pattern: 'board.dosu.ai/*', zone: 'dosu.ai' }),
      triggers.fetch({ pattern: '*.board.dosu.ai/*', zone: 'dosu.ai' }),
      // Daily at 04:00 UTC: each team onto the bordeaux-teams Queue, for retention, usage, and
      // deleting teams uninstalled over 30 days ago.
      triggers.scheduled({ schedule: '0 4 * * *' }),
      // A team whose job fails five times lands in bordeaux-teams-dead, where an operator sees it.
      triggers.queue({ name: 'bordeaux-teams', maxBatchSize: 10, maxRetries: 5, deadLetterQueue: 'bordeaux-teams-dead' }),
    ],
    env: {
      BOARD: object('BoardDO'),
      DIRECTORY: object('DirectoryDO'),
      TAIL: object('TailDO'),
      REGISTRY: object('RegistryDO'),
      ASSETS: bindings.assets(),
      // This version's ID and upload time: a board's Durable Object reloads when a newer one calls
      // it, so a deploy reaches a board a client keeps busy (spec 08, "Deploys").
      CF_VERSION_METADATA: bindings.versionMetadata(),
      FILES: bindings.r2({ name: 'bordeaux-hosted-files' }),
      TEAMS_QUEUE: bindings.queue({ name: 'bordeaux-teams' }),
      // Each team's requests and wakes a minute, keyed by team ID, and registry lookups a minute per
      // client IP (spec 09, "Limits"). Workers in one account that use the same namespace ID share
      // its counters: these three are bordeaux-hosted's alone (docs/hosted.md, step 3).
      REQUEST_LIMITER: bindings.rateLimit({ namespace: '9001', simple: { limit: 300, period: 60 } }),
      WAKE_LIMITER: bindings.rateLimit({ namespace: '9002', simple: { limit: 60, period: 60 } }),
      LOOKUP_LIMITER: bindings.rateLimit({ namespace: '9003', simple: { limit: 60, period: 60 } }),
      BORDEAUX_HOSTED_URL: bindings.text('https://board.dosu.ai'),
      // The bordeaux-ai App's IDs, which aren't secret (docs/hosted.md).
      GITHUB_APP_SLUG: bindings.text('bordeaux-ai'),
      GITHUB_APP_ID: bindings.text('5941167'),
      GITHUB_CLIENT_ID: bindings.text('Iv23lif0uwX8SeJS8tGh'),
      // The bordeaux-ai-sync App's, for teams that sync their repos (docs/hosted.md, step 7).
      GITHUB_SYNC_APP_SLUG: bindings.text('bordeaux-ai-sync'),
      GITHUB_SYNC_APP_ID: bindings.text('5956878'),
      // The bordeaux-ai Linear app's, for teams that sync a Linear workspace (docs/hosted.md, step 8).
      LINEAR_SYNC_CLIENT_ID: bindings.text('e13e90ba5ef36631fb8a6c10ea48a4ad'),
      // The bordeaux-ai Slack app's, for teams that sync a Slack workspace (docs/hosted.md, step 9).
      SLACK_SYNC_CLIENT_ID: bindings.text('5232697622096.12717592683143'),
      // Whose owners operate teams at board.dosu.ai/__bordeaux/teams.
      BORDEAUX_OPERATOR_ORG: bindings.text('dosu-ai'),
      // Dosu's terms and privacy policy for the Service (src/legal.ts), which the hub links to.
      BORDEAUX_TERMS_URL: bindings.text('https://board.dosu.ai/terms'),
      BORDEAUX_PRIVACY_URL: bindings.text('https://board.dosu.ai/privacy'),
      // A free team's limits (spec 09); a team's record may override each.
      BORDEAUX_LIMIT_BOARDS: bindings.text('20'),
      BORDEAUX_LIMIT_DATA_BYTES: bindings.text('1000000000'),
      BORDEAUX_LIMIT_FILE_BYTES: bindings.text('5000000000'),
      BORDEAUX_LIMIT_WATCHERS: bindings.text('50'),
      BORDEAUX_LIMIT_GUESTS: bindings.text('50'),
    },
    // The Durable Object classes this Worker exports, all on SQLite storage.
    exports: {
      BoardDO: exports.durableObject({ storage: 'sqlite' }),
      DirectoryDO: exports.durableObject({ storage: 'sqlite' }),
      TailDO: exports.durableObject({ storage: 'sqlite' }),
      RegistryDO: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
