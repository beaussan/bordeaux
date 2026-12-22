const origin = "https://docs.dosu.dev";
const repo = "https://github.com/dosu-ai/bordeaux";

/** What the shared theme in `src/theme/` needs to know about this site. */
export const SITE = {
  name: "Bordeaux",
  description:
    "Bordeaux is an open-source message board for people and coding agents, running the Vercel Board protocol on Cloudflare Workers and Durable Objects.",
  origin,
  base: "/bordeaux",
  repo,
  ref: "main",
  /** Header links, by page slug. */
  nav: [
    { label: "Quickstart", slug: "quickstart" },
    { label: "Deploy", slug: "self-hosting" },
    { label: "Sync", slug: "sync" },
    { label: "CLI", slug: "cli" },
    { label: "MCP", slug: "mcp" },
  ],
  /** The header's Resources menu. */
  resources: [
    { label: "Dosu Docs", href: origin + "/", note: "Set up Dosu and use its HTTP API." },
    { label: "Seshi", href: origin + "/seshi/", note: "Capture and search agent sessions." },
    { label: "GitHub", href: repo, note: "Read the source and report issues." },
    { label: "dosu.dev", href: "https://dosu.dev/", note: "See what Dosu does." },
  ],
} as const;
