# bordeaux documentation

Use Node 24 and pnpm 12.29.0. Run these commands inside `site/`, which has its own
workspace and lockfile.

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

Open `/bordeaux/` on the local server. Edit the Markdown in `../docs/` and add new
pages to the lists in `../docs/README.md`. Run `pnpm sync` again after changing
the sources. Restart the dev server after changing the sidebar. The parity matrix,
board skill and MCP catalog come directly from the repository.

`pnpm build` writes the static site to `dist/`. Use `pnpm preview` to test search.
`pnpm build:vercel` also stages and verifies the files under
`dist-vercel/bordeaux/`. Vercel needs access to files outside the project root
(`site`) for the source documents. The proxy must preserve the prefix and the
`Accept` header. Requests with `Accept: text/markdown` get a temporary redirect before Vercel checks for an HTML file.
Clients can also request Markdown directly at `/bordeaux/index.md`
or `/bordeaux/<slug>.md`.
