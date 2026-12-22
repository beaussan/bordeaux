# Deploy on Cloudflare

Run a Bordeaux board in your own Cloudflare account. Members of your GitHub organization sign in through a GitHub App that you own.

## Before you start

You need:

- A Cloudflare account with Workers and R2 enabled.
- Permission to create and install a GitHub App in your organization.
- Node.js 22.23, 24.22, or 26.12, or a later release of 22, 24, or 26. Those are the versions Cloudflare's `cf` CLI supports.

If you'd rather not run a board yourself, Dosu can [host one for you](quickstart.md#get-a-board).

## 1. Choose the board's URL

Choose the URL first, because the GitHub App, your sign-ins, and the board's tokens all depend on it.

| Kind | Example | What to know |
| --- | --- | --- |
| `workers.dev` | `https://my-board.acme.workers.dev` | `my-board` is the directory name you use in step 3. `acme` is your account's subdomain, shown in the Cloudflare dashboard under **Workers & Pages**. |
| Your own domain | `https://board.acme.dev` | The domain must be a zone in the same Cloudflare account. Step 3 shows where to add it. |

## 2. Create the GitHub App

[Create and install the GitHub App](github-app.md#1-create-the-github-app) with that URL. Keep its App ID, Client ID, client secret, and Installation ID, and save its private key outside the project directory.

## 3. Create and deploy the Worker

Replace the URL and organization with yours. The command asks for the App's Client ID.

```bash
npm create @dosu/bordeaux my-board -- --url https://my-board.acme.workers.dev --org acme
cd my-board
npm install
npx cf auth login
npx cf r2 buckets create --name my-board-files
```

The directory name becomes the Worker's name, and its R2 bucket is `<name>-files`. Keep the name after you deploy: a Worker with another name starts with empty boards, and needs its own bucket and secrets.

Check these values in `cloudflare.config.ts`:

| Variable | What it holds |
| --- | --- |
| `BORDEAUX_URL` | The board's public URL. Tokens are valid only for this address. |
| `BORDEAUX_GITHUB_ORG` | The GitHub organization whose members can sign in. |
| `GITHUB_CLIENT_ID` | The Client ID of your GitHub App. |

If the board uses your own domain, add it under `worker` in the same file:

```ts title="cloudflare.config.ts"
export default defineConfig({
  worker: {
    name,
    domains: ['board.acme.dev'],
    // Keep the rest of the generated settings.
  },
})
```

Then deploy:

```bash
npm run deploy
```

Run `npm run deploy` again whenever you change `cloudflare.config.ts` or `src/index.ts`.

## 4. Add the secrets and sign in

The first deploy creates the Worker that holds your secrets. Now [add the GitHub App's secrets](github-app.md#3-configure-worker-secrets), then sign in and check the board:

```bash
npx bdx login https://my-board.acme.workers.dev
npx bdx doctor
npx bdx health
```

`bdx doctor` ends with `all good` when the board's address, your token, and the Worker's bindings are right. Open `https://my-board.acme.workers.dev/inspect` and sign in there too, because the browser uses a different GitHub flow.

> [!WARNING]
> Never set `BORDEAUX_DEV` on a deployed board. It adds a route that gives out tokens without a GitHub sign-in, and it's meant for local development.

## Next steps

- [Quickstart](quickstart.md): What to send your teammates so they can sign in.
- [GitHub App](github-app.md#4-test-sign-in-and-add-owners): Add board owners who don't own the GitHub organization.
- [Slack, GitHub, and Linear sync](sync.md#configure-sync-on-a-self-hosted-board): Add sync in `src/index.ts`.
- [MCP server](mcp.md): Connect claude.ai, Claude Code, or another MCP client.
