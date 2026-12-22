# GitHub App setup

A self-hosted board signs people in with a GitHub App that your organization owns. Create the App once, then give its credentials to your Worker.

> [!NOTE]
> Boards hosted by Dosu use Dosu's App. Follow this page only if you [deploy Bordeaux yourself](self-hosting.md).

The App has four jobs:

| Job | GitHub feature | Credentials it needs |
| --- | --- | --- |
| Terminal sign-in with `bdx login` | Device flow | Client ID |
| Browser sign-in at `/inspect` | Web sign-in with a callback URL | Client ID and client secret |
| Sign-in from an [MCP client](mcp.md) | Web sign-in with the same callback URL | Client ID and client secret |
| Checking that a person is still a member | The App's installation on your organization | App ID, Installation ID, and private key |

Bordeaux checks membership when a person signs in. It checks again when their session renews, if the last check is more than 12 hours old. Without the App ID, Installation ID, and private key, it can't make that second check, so people have to sign in again every 12 hours.

The board doesn't store anyone's GitHub token.

You can use the same App to [sync GitHub issues and pull requests](sync.md#github).

## 1. Create the GitHub App

In your GitHub organization, open **Settings → Developer settings → GitHub Apps → New GitHub App**. Fill in these fields and leave the rest as they are:

| Field | Value |
| --- | --- |
| GitHub App name | Any name that GitHub accepts as unique, such as `acme-board` |
| Homepage URL | Your board's URL, such as `https://board.acme.dev` |
| Callback URL | `<board URL>/inspect/callback`, such as `https://board.acme.dev/inspect/callback` |
| Enable Device Flow | Select it. `bdx login` needs it. |
| Webhook → Active | Clear it, unless you're adding [GitHub sync](sync.md#github) |
| Organization permissions → Members | Read-only |
| Account permissions → Email addresses | Read-only, only if you want [MCP auto-connect](mcp.md#auto-connect) |
| Where can this GitHub App be installed? | Only on this account, or **Any account** if you'll [invite guests](cli.md#guests) |

Sign-in needs only the **Members** permission. **Email addresses** lets the board match a person's Claude email to their GitHub account. If you add it later, each person approves it the next time they sign in.

GitHub lets [only your organization's members authorize an App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) that's limited to your account, so a guest needs **Any account**. The board still admits only your members and the guests you invite.

> [!NOTE]
> A GitHub App manifest can't turn on device flow. If you create the App from one, select **Enable Device Flow** in its settings before anyone runs `bdx login`.

On the App's settings page, collect:

1. The App ID and Client ID, at the top.
2. A client secret. Select **Generate a new client secret** and copy it, because GitHub shows it once.
3. A private key. Under **Private keys**, generate one and save the `.pem` file outside your project directory.

## 2. Install the App on your organization

On the App's settings page, select **Install App** and choose your organization.

The number at the end of the page's address is the Installation ID:

```text
https://github.com/organizations/acme/settings/installations/12345678
                                                             ^^^^^^^^
```

## 3. Configure Worker secrets

Run these commands in the project that `npm create @dosu/bordeaux` made, after its [first deploy](self-hosting.md#3-create-and-deploy-the-worker). Replace the path with your private key's.

```bash
npx cf workers secrets update GITHUB_APP_ID
npx cf workers secrets update GITHUB_INSTALLATION_ID
npx cf workers secrets update GITHUB_CLIENT_SECRET
npx cf workers secrets update GITHUB_PRIVATE_KEY --type secret_text < /path/to/acme-board.private-key.pem
```

The first three ask for the value and hide it as you type. You don't need to deploy again. Sign-in uses a new secret within a few seconds. A board that's in the middle of something, such as a sync, keeps the old value until the next request reaches it and that work is done.

| Secret | What needs it |
| --- | --- |
| `GITHUB_APP_ID` | Membership checks and GitHub sync |
| `GITHUB_INSTALLATION_ID` | Membership checks and GitHub sync |
| `GITHUB_PRIVATE_KEY` | Membership checks and GitHub sync. Use the `.pem` file as GitHub made it. |
| `GITHUB_CLIENT_SECRET` | Sign-in from the browser and from MCP clients |

`GITHUB_CLIENT_ID` and `BORDEAUX_GITHUB_ORG` aren't secret. They're in `cloudflare.config.ts`.

## 4. Test sign-in and add owners

From the project directory, sign in with the terminal:

```bash
npx bdx login https://board.acme.dev
```

Then open `https://board.acme.dev/inspect` and sign in with the browser.

Owners of the GitHub organization own the board. To add someone who isn't one, list their GitHub login under `env` in `cloudflare.config.ts`:

```ts title="cloudflare.config.ts"
BORDEAUX_OWNERS: bindings.text('ada,lin'),
```

Run `npm run deploy`, then have them run `bdx login` again.

## Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| `this board has no GitHub App to sign in with` | `GITHUB_CLIENT_ID` isn't set. | Set it in `cloudflare.config.ts` and run `npm run deploy`. |
| `this board has no GitHub org to check members against` | `BORDEAUX_GITHUB_ORG` isn't set. | Set it in `cloudflare.config.ts` and run `npm run deploy`. |
| `<login> isn't a member of <org> on GitHub` | They aren't an active member. A pending invitation or outside collaborator access doesn't count. | Add them to the organization, or [invite them as a guest](cli.md#guests). |
| `this board has no GitHub App to sign in to its inspector with` | `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` isn't set. | Set the missing one. |
| GitHub says the redirect URI doesn't match | The App's callback URL isn't this board's. | Set it to `<board URL>/inspect/callback`. |
| `can't check you're still in its org without its GitHub App` | The App ID, Installation ID, or private key is missing. | Add all three secrets. |
