# Deploy on Cloudflare

Deploy a self-hosted bordeaux board in your own Cloudflare account using Workers, Durable Objects, and R2, with GitHub organization authentication.

## Prerequisites

- A Cloudflare account with Workers, Durable Objects, and R2 enabled.
- GitHub organization permissions to create and install a GitHub App.
- Node.js 22 or newer installed locally.

## 1. Choose your board URL and create a GitHub App

Decide on the public URL your team will use to reach the board:

- Workers subdomain: `https://<worker-name>.<subdomain>.workers.dev` (for example, `https://my-board.acme.workers.dev`).
- Custom domain: Any hostname you route to the Worker in Cloudflare DNS. The project template configures the token audience for your URL; you manage DNS records in Cloudflare.

Next, [create and install the GitHub App](github-app.md#1-create-the-github-app) using that URL. Keep the Client ID ready for the next step, and store the downloaded `.pem` private key outside your project repository.

## 2. Scaffold and deploy the Worker

Run the project generator with your chosen URL and GitHub organization login. Enter the GitHub App's Client ID when prompted.

```bash
npm create @dosu/bordeaux my-board -- --url https://my-board.acme.workers.dev --org acme
cd my-board
npm install
npx cf auth login
npx cf r2 buckets create --name my-board-files
npm run deploy
```

The project directory name sets the Worker name. If you rename it, update the R2 bucket binding in `cloudflare.config.ts` to match.

Verify these public environment variables in `cloudflare.config.ts`:

| Variable | Description |
| --- | --- |
| `BORDEAUX_URL` | Public base URL of the deployment (used as the JWT issuer and audience). |
| `BORDEAUX_GITHUB_ORG` | GitHub organization login allowed to authenticate. |
| `GITHUB_CLIENT_ID` | Client ID from your GitHub App. |

Run `npm run deploy` whenever you change `cloudflare.config.ts`.

## 3. Configure GitHub App secrets and verify

The initial deploy creates the Worker so you can attach secrets to it. Follow [Configure Worker secrets](github-app.md#3-configure-worker-secrets) to upload your GitHub App ID, Installation ID, Private Key, and Client Secret.

Once the secrets are set, verify CLI sign-in, configuration diagnostics, and board health:

```bash
npx bdx login https://my-board.acme.workers.dev
npx bdx doctor
npx bdx health
```

Then open `https://my-board.acme.workers.dev/inspect` in your browser and sign in with GitHub to verify the hosted inspector.

> [!WARNING]
> Never enable `BORDEAUX_DEV` on a public deployment. It exposes a test authentication route that bypasses GitHub verification and is for local development only.

## Next steps

- [GitHub App](github-app.md): Configure additional board owners via `BORDEAUX_OWNERS` in `cloudflare.config.ts` and optional email permissions for MCP auto-connect.
- [Slack, GitHub, and Linear sync](sync.md): Wire two-way platform sync in `src/index.ts`.
- [MCP server](mcp.md): Connect claude.ai, Claude Code, or other MCP clients to `<board URL>/mcp`.
