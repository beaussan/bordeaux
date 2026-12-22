# Bordeaux documentation site

This builds [docs.dosu.dev/bordeaux](https://docs.dosu.dev/bordeaux/) from the Markdown in this
repository: `../docs/`, `../PARITY.md`, and `../skills/board/`.

Use Node 24 and pnpm 12.29.0. `site/` has its own workspace and lockfile, so run these inside it:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm dev
```

Open `/bordeaux/` on the local server.

## Change the text

Edit the Markdown in the repository, not in `src/content/`, which `pnpm sync` writes. After an
edit, run `pnpm sync` again.

- **A new page** goes in one of the lists in `../docs/README.md`, which make the sidebar. Restart
  the dev server to see it there.
- **The home page's columns** are the sections of `../docs/home.md` that list pages. Its first
  paragraph is the text under the headline.
- **A page's description**, for search engines and link previews, is its first paragraph, unless
  `scripts/docs-source.ts` has one for it.

## Change the design

| Path | What it holds |
| --- | --- |
| `src/theme/` | Dosu's docs theme: type, colors, layout, header, sidebar, home page title, and the Markdown plugins its tables and code need. Dosu's other docs sites copy this directory, so change the shared look here and keep Bordeaux's name out of it. |
| `src/styles/accent.css` | Bordeaux's wine, the one color that isn't Dosu's |
| `site.config.ts` | The site's name, addresses, header links, and Resources menu |
| `src/components/` | The home page. The 404 page's text is in `scripts/sync-docs.ts`. |
| `scripts/og-image.ts` | The link preview image. `pnpm og` draws `public/og.png` again. |

The text is in Mona Sans, which the site bundles. The home page's title is in PP Mondwest, which is
licensed to Dosu. Never commit its file, because this repository is public. `vercel.json` serves
dosu.dev's copy at `/bordeaux/fonts/`, and `src/theme/HomeTitle.astro` loads it from there. `pnpm dev`
loads it from dosu.dev. `pnpm preview` can't load it, so its title is in Georgia.

## Build and check it

`pnpm build` writes the site to `dist/`. Run `pnpm preview` after it to try search, which `pnpm dev`
doesn't have.

`pnpm build:vercel` also stages the files in `dist-vercel/bordeaux/`, as Vercel serves them, and
checks them. It fails if a link or a `#heading` in a page or its Markdown copy leads nowhere.

## For agents

Each page has a Markdown copy at `/bordeaux/<slug>.md`. A request to a page with
`Accept: text/markdown` is redirected to it. `llms.txt` lists the copies, and `llms-full.txt` has
all of them in one file. `pnpm sync` writes all three.

## Deploy it

Vercel builds from `site/` and needs access to the files outside it. docs.dosu.dev proxies
`/bordeaux`, and must keep the prefix and the `Accept` header.
