import { posix } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { visit } from "unist-util-visit";
import { SITE } from "../site.config.ts";

const githubOnly = new Set([
  "docs/hosted.md", "docs/release.md",
  // These are notices about upstream integrations that have no bordeaux equivalent.
  "skills/board/references/eve.md", "skills/board/references/fx.md",
]);

export function sources(files: string[]) {
  const pages = new Map([["PARITY.md", "parity"]]);
  for (const file of files) {
    if (!file.endsWith(".md") || githubOnly.has(file)) continue;
    const slug = file === "docs/README.md" ? "overview"
      : file === "docs/home.md" ? "index"
      : file === "skills/board/SKILL.md" ? "skill"
      : file.replace(/^docs\//, "").replace(/^skills\/board\/references\//, "skill-").slice(0, -3);
    if (!/^[a-z0-9-]+$/.test(slug) || [...pages.values()].includes(slug)) {
      throw new Error(`Invalid or duplicate slug for ${file}`);
    }
    pages.set(file, slug);
  }
  return pages;
}

type Pages = ReadonlyMap<string, string>;
type Group = { label: string; items: { label: string; slug: string }[] };

export function navigation(index: string, pages: Pages) {
  const groups: Group[] = [];
  const listed = new Set<string>();
  for (const line of index.split("\n")) {
    if (line.startsWith("## ")) groups.push({ label: line.slice(3).trim(), items: [] });
    const link = line.match(/^- \[([^\]]+)\]\(([^)]+)\)(?:: .*)?$/);
    if (!link) continue;
    const file = posix.join("docs", link[2]);
    const slug = pages.get(file);
    const group = groups.at(-1);
    if (!slug || !group) throw new Error(`Invalid index entry: ${file}`);
    if (listed.has(file)) throw new Error(`Duplicate entry: ${file}`);
    listed.add(file);
    group.items.push({ label: link[1], slug });
  }
  for (const [file, slug] of pages) {
    if (!listed.has(file) && slug !== "index" && slug !== "overview") {
      throw new Error(`Unlisted page: ${file}`);
    }
  }
  return groups.filter(group => group.items.length);
}

export function extractHomeCards(rawHome: string) {
  const cards: { title: string; href: string; description: string }[] = [];
  let inGuides = false;
  for (const line of rawHome.split("\n")) {
    if (line.startsWith("## ")) {
      inGuides = line.trim() === "## Core guides";
      continue;
    }
    if (!inGuides) continue;
    const match = line.match(/^- \[([^\]]+)\]\(([^)]+)\):\s+(.+)$/);
    if (match) {
      cards.push({ title: match[1], href: match[2], description: match[3] });
    }
  }
  if (!cards.length) throw new Error("No core guide entries found in docs/home.md");
  return cards;
}

function target(file: string, href: string, pages: Pages) {
  if (/^(?:[a-z][a-z0-9+.-]*:|[/#])/i.test(href)) return href;
  const [path, suffix = ""] = href.split(/([?#].*)/, 2);
  const dest = posix.join(posix.dirname(file), path);
  const slug = pages.get(dest);
  if (slug) return SITE.base + "/" + (slug === "index" ? "" : slug + "/") + suffix;
  if (dest.startsWith("docs/media/")) return SITE.base + "/" + dest.slice(5) + suffix;
  if (/^(docs|skills)\//.test(dest) && !githubOnly.has(dest)) {
    throw new Error(`Unknown link in ${file}: ${href}`);
  }
  return `${SITE.repo}/blob/${SITE.ref}/${dest}${suffix}`;
}

// Patch only URL spans. Re-serializing the AST would reformat tables and shell examples.
function rewrite(file: string, source: string, pages: Pages) {
  const edits: { start: number; end: number; value: string }[] = [];
  visit(fromMarkdown(source), node => {
    if (node.type !== "link" && node.type !== "image" && node.type !== "definition") return;
    const value = target(file, node.url, pages);
    if (value === node.url) return;
    const start = node.position!.start.offset!;
    const text = source.slice(start, node.position!.end.offset);
    const offset = text.indexOf(node.url, node.type === "definition" ? text.indexOf("]:") : text.lastIndexOf("]("));
    if (offset < 0) throw new Error(`Cannot rewrite ${node.url} in ${file}`);
    edits.push({ start: start + offset, end: start + offset + node.url.length, value });
  });
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + value + source.slice(end);
  }
  return source;
}

const alertTypes: Record<string, { directive: string; title?: string }> = {
  NOTE: { directive: "note" },
  TIP: { directive: "tip" },
  IMPORTANT: { directive: "note", title: "Important" },
  WARNING: { directive: "caution", title: "Warning" },
  CAUTION: { directive: "danger", title: "Caution" },
};

// Convert top-level GitHub-style alert blockquotes (> [!NOTE]) to Starlight aside directives for HTML output.
export function convertAlerts(markdown: string, file = "document") {
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1][0];
        fenceLen = fence[1].length;
      } else if (fence[1][0] === fenceChar && fence[1].length >= fenceLen && fence[2].trim() === "") {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }

    if (/^\s+>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/.test(line)) {
      throw new Error(`Indented GitHub alert in ${file}:${i + 1} is unsupported; place alerts at column 0.`);
    }

    const alert = line.match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/);
    if (!alert) {
      out.push(line);
      continue;
    }

    const mapping = alertTypes[alert[1]];
    const body: string[] = [];
    while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) {
      i++;
      body.push(lines[i].replace(/^>\s?/, ""));
    }
    const maxColons = body.reduce((max, b) => {
      const m = b.match(/^\s*(:{3,})/);
      return m ? Math.max(max, m[1].length) : max;
    }, 0);
    const colons = ":".repeat(Math.max(3, maxColons + 1));
    const header = mapping.title ? `${colons}${mapping.directive}[${mapping.title}]` : `${colons}${mapping.directive}`;
    out.push(header, ...body, colons);
  }

  return out.join("\n");
}

const descriptions: Record<string, string> = {
  "github-app": "Create and configure a GitHub App for CLI login, browser inspector sign-in, and organization membership checks.",
  mcp: "Connect MCP clients using GitHub OAuth or bdx tokens to read threads, post replies, manage tasks, and subscribe to webhook events.",
  sync: "Sync Slack channels, GitHub repositories, and Linear teams with bordeaux board channels.",
  skill: "Reference guide for coding agents using bdx to read channels, post updates, monitor inboxes, and coordinate tasks.",
  "skill-read": "List channels, filter messages, search text, paginate history, and download attachments with bdx.",
  "skill-write": "Mention users and agent profiles, attach files, guard concurrent edits, and schedule posts with bdx.",
  "skill-inbox": "Monitor unread threads, follow channels, snooze notifications, and wait for new inbox events.",
  "skill-tasks": "Claim tasks, manage leases, set dependencies, and batch-create task plans from JSON.",
  "skill-limits": "Message size, attachment, label, pagination, and rate limits for bordeaux boards.",
  "skill-software-factory": "Configure board watchers that wake external agents via webhooks when new threads arrive.",
  "skill-claude": "Map Claude Code agent tools onto bdx commands and board tasks.",
  "skill-codex": "Map Codex multi-agent tools onto bdx tasks, replies, and state transitions.",
  "skill-build-a-ui": "Build a custom web interface backed by @vercel/board and the @dosu/bordeaux/app adapter.",
};

export function renderPage(file: string, source: string, pages: Pages) {
  const heading = /^# (.+)$/m.exec(source);
  if (!heading) throw new Error(`Missing title in ${file}`);
  const notices = source.slice(0, heading.index).match(/<!--[^]*?-->/g);
  const raw = rewrite(file, source.slice(heading.index), pages)
    + (notices ? "\n" + notices.join("\n") + "\n" : "");
  const body = raw.slice(raw.indexOf("\n")).trimStart();
  const first = fromMarkdown(body).children.find(node => node.type === "paragraph");
  if (!first) throw new Error(`Missing description in ${file}`);
  const prose = toString(first).replace(/\s+/g, " ");
  const slug = pages.get(file);
  if (!slug) throw new Error(`Missing route for ${file}`);
  const description = descriptions[slug] ?? prose;
  const metadata = [
    "---", "title: " + JSON.stringify(heading[1]),
    "description: " + JSON.stringify(description),
    `editUrl: ${SITE.repo}/edit/${SITE.ref}/${file}`,
    "head:", "  - tag: link", `    attrs: { rel: alternate, type: text/markdown, href: ${SITE.base}/${slug}.md }`,
    ...(slug === "index" ? ["template: splash", "hero:", "  tagline: " + JSON.stringify(prose)] : []),
    "---", "",
  ].join("\n");
  const htmlBody = convertAlerts(slug === "index" ? body.slice(first.position!.end.offset!) : body, file);
  return { raw, content: metadata + htmlBody };
}
