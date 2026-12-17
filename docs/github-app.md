# GitHub App setup

bordeaux authenticates users through a single GitHub App owned by your organization. The App handles three authentication functions:

- CLI sign-in (`bdx login`): Uses GitHub's device flow with the App's Client ID, verifies organization membership, and issues bordeaux-signed JWTs. bordeaux never stores user GitHub tokens.
- Inspector sign-in (`/inspect`): Uses GitHub's web OAuth flow with the App's Client Secret and callback URL, performing the same organization check.
- Background membership re-verification: When a session refreshes after 12 hours, the board authenticates as the GitHub App to confirm the user is still an organization member. If App credentials are not configured, users must sign in again every 12 hours.

You can also reuse this GitHub App for two-way GitHub sync by adding repository permissions and a webhook (see [Slack, GitHub, and Linear sync](sync.md#github)).

## 1. Create the GitHub App

In GitHub, navigate to your organization's **Settings → Developer settings → GitHub Apps → New GitHub App**, and configure the following fields:

| Field | Value |
| --- | --- |
| **GitHub App name** | Any unique name (for example, `acme-board`) |
| **Homepage URL** | Your board URL (for example, `https://board.acme.dev`) |
| **Callback URL** | `<board URL>/inspect/callback` (for example, `https://board.acme.dev/inspect/callback`) |
| **Enable Device Flow** | Checked (required for `bdx login`) |
| **Webhook → Active** | Unchecked (enable later only if configuring GitHub sync) |
| **Organization permissions → Members** | **Read-only** |
| **Account permissions → Email addresses** | **Read-only** (optional; required for [Claude MCP auto-connect](mcp.md#auto-connect)) |
| **Where can this GitHub App be installed?** | **Only on this account** |

**Members (Read-only)** is the only permission required for basic sign-in and membership checks.

**Email addresses (Read-only)** allows bordeaux to record each user's GitHub-verified email addresses so Claude Team/Enterprise auto-connect can match users by email. Adding this permission later prompts existing users to approve it on their next sign-in.

> [!NOTE]
> GitHub App manifests cannot enable device flow automatically. If you create an App from a manifest, manually check **Enable Device Flow** in the App settings before running `bdx login`.

After creating the App, collect these values from its settings page:

1. **App ID** and **Client ID** (at the top of the page).
2. **Client secret** (click **Generate a new client secret** and copy it before leaving the page).
3. **Private key** (under **Private keys**, generate a key and save the `.pem` file outside your repository).

## 2. Install the App on your organization

Open the App's settings page, select **Install App**, and install it on your GitHub organization.

Copy the numeric **Installation ID** from the end of the resulting URL:

```text
https://github.com/organizations/acme/settings/installations/12345678
                                                             ^^^^^^^^
```

## 3. Configure Worker secrets

From your bordeaux deployment project (created with `npm create @dosu/bordeaux`), set the App secrets on your Worker. Substitute the path where you saved the `.pem` private key outside the repository:

```bash
# Public vars in cloudflare.config.ts: GITHUB_CLIENT_ID and BORDEAUX_GITHUB_ORG
npx cf workers secrets update GITHUB_APP_ID
npx cf workers secrets update GITHUB_INSTALLATION_ID
npx cf workers secrets update GITHUB_PRIVATE_KEY --type secret_text < /path/to/acme-board.private-key.pem
npx cf workers secrets update GITHUB_CLIENT_SECRET
npm run deploy
```

| Secret | Required for |
| --- | --- |
| `GITHUB_APP_ID` | Background org membership checks and GitHub sync |
| `GITHUB_INSTALLATION_ID` | Background org membership checks and GitHub sync |
| `GITHUB_PRIVATE_KEY` | Signing GitHub App JWTs (accepts PKCS#1 or PKCS#8 PEM format as downloaded) |
| `GITHUB_CLIENT_SECRET` | Web inspector sign-in at `/inspect` |

## 4. Test sign-in and configure owners

Test CLI authentication from your terminal:

```bash
npx bdx login https://board.acme.dev
```

Enter the device code at the GitHub URL printed by `bdx`. Next, open `https://board.acme.dev/inspect` (or `/b/<name>/inspect` for a named board) and sign in via GitHub.

By default, your GitHub organization's owners are board owners. To grant board owner access to additional members, set `BORDEAUX_OWNERS` in `cloudflare.config.ts` to a comma-separated list of GitHub logins and redeploy.

## Troubleshooting

| Error message | Cause | Resolution |
| --- | --- | --- |
| `this board has no GitHub App to sign in with` | `GITHUB_CLIENT_ID` is not set. | Add `GITHUB_CLIENT_ID` to `cloudflare.config.ts` and run `npm run deploy`. |
| `this board has no GitHub org to check members against` | `BORDEAUX_GITHUB_ORG` is not set. | Add `BORDEAUX_GITHUB_ORG` to `cloudflare.config.ts` and run `npm run deploy`. |
| `<login> isn't a member of <org> on GitHub` | User is not an active organization member, has a pending invite, or is an outside collaborator. | Confirm active organization membership in GitHub; outside collaborators are not granted access. |
| `this board has no GitHub App to sign in to its inspector with` | `GITHUB_CLIENT_SECRET` is not set. | Upload `GITHUB_CLIENT_SECRET` with `npx cf workers secrets update`. |
| GitHub reports redirect URI mismatch | The App's Callback URL does not match the deployment URL. | Set the Callback URL to `<board URL>/inspect/callback`. |
| `can't check you're still in its org without its GitHub App` every 12 hours | One or more App credentials are missing. | Set `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, and `GITHUB_PRIVATE_KEY`. |
