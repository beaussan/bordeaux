# Deploy on Cloudflare

Create a Worker in your Cloudflare account, store attachments in R2 and let members of your GitHub organization sign in.

## Choose a URL

You need a Cloudflare account with Workers, Durable Objects and R2, and permission to
install a GitHub App on your organization. Pick the public URL people will use.
For example, the Worker `my-board` on the Workers subdomain `acme` uses
`https://my-board.acme.workers.dev`. If you choose a custom domain, connect it
to the Worker in Cloudflare. The generator sets the token audience and leaves DNS to you.

[Create and install the GitHub App](github-app.md#1-create-the-app) with that URL.
Keep its client ID handy. Store the private key outside the project.

## Make the project

Replace the URL and organization with your own. Enter the App's client ID when prompted.

```bash
npm create @dosu/bordeaux my-board -- --url https://my-board.acme.workers.dev --org acme
cd my-board
npm install
npx cf auth login
npx cf r2 buckets create --name my-board-files
npm run deploy
```

The directory name determines the Worker name. If you change it, match the bucket
name in `cloudflare.config.ts`. Check `BORDEAUX_URL`, `BORDEAUX_GITHUB_ORG` and
`GITHUB_CLIENT_ID` there. Run `npm run deploy` again after any config change.

## Finish sign-in

The first deploy creates the Worker. Now [set the App secrets](github-app.md#3-give-the-board-the-apps-details)
on that Worker. Use the path to your saved key when you pipe it to the CLI.

```bash
npx bdx login https://my-board.acme.workers.dev
npx bdx doctor
npx bdx health
```

Visit `/inspect` on the same host and sign in separately. To bring existing discussions
onto the default board, [configure sync](sync.md) in `src/index.ts`.
Keep `BORDEAUX_DEV` local. It enables a test sign-in route that bypasses GitHub.
