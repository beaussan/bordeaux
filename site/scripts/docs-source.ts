import { posix } from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toString } from "mdast-util-to-string";
import { visit } from "unist-util-visit";
import { SITE } from "../site.config.ts";

const githubOnly = new Set([
  "docs/hosted.md", "docs/release.md",
  // These are notices about upstream integrations that have no Bordeaux equivalent.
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

/** The home page's groups of links: each `## ` section of docs/home.md that lists pages. */
export function homeGroups(home: string) {
  const groups: { title: string; links: { label: string; href: string; description: string }[] }[] = [];
  for (const line of home.split("\n")) {
    if (line.startsWith("## ")) groups.push({ title: line.slice(3).trim(), links: [] });
    const link = line.match(/^- \[([^\]]+)\]\(([^)]+)\):\s+(.+)$/);
    if (link) groups.at(-1)?.links.push({ label: link[1], href: link[2], description: link[3] });
  }
  const listed = groups.filter(group => group.links.length);
  if (!listed.length) throw new Error("No lists of pages found in docs/home.md");
  return listed;
}

/** Where a page's links go: other HTML pages, or other Markdown twins for an agent reading one alone. */
type Format = "html" | "markdown";

function target(file: string, href: string, pages: Pages, format: Format) {
  if (/^(?:[a-z][a-z0-9+.-]*:|[/#])/i.test(href)) return href;
  const [path, suffix = ""] = href.split(/([?#].*)/, 2);
  const dest = posix.join(posix.dirname(file), path);
  const slug = pages.get(dest);
  const root = (format === "markdown" ? SITE.origin : "") + SITE.base + "/";
  if (slug && format === "markdown") return root + slug + ".md" + suffix;
  if (slug) return root + (slug === "index" ? "" : slug + "/") + suffix;
  if (dest.startsWith("docs/media/")) return root + dest.slice(5) + suffix;
  if (/^(docs|skills)\//.test(dest) && !githubOnly.has(dest)) {
    throw new Error(`Unknown link in ${file}: ${href}`);
  }
  return `${SITE.repo}/blob/${SITE.ref}/${dest}${suffix}`;
}

// Patch only URL spans. Re-serializing the AST would reformat tables and shell examples.
function rewrite(file: string, source: string, pages: Pages, format: Format) {
  const edits: { start: number; end: number; value: string }[] = [];
  visit(fromMarkdown(source), node => {
    if (node.type !== "link" && node.type !== "image" && node.type !== "definition") return;
    const value = target(file, node.url, pages, format);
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

/** llms.txt: the home and overview pages, then the overview's own index, which links to every other page's Markdown. */
export function llmsIndex(overview: string) {
  const { name, description, origin, base } = SITE;
  return [
    `# ${name}`, `> ${description}`,
    `Every link below is a page in Markdown. To load them all at once, fetch [llms-full.txt](${origin}${base}/llms-full.txt).`,
    `- [Home](${origin}${base}/index.md): What Bordeaux does, and where to start.\n- [Overview](${origin}${base}/overview.md): Every page, by topic.`,
    overview.slice(overview.indexOf("\n## ") + 1),
  ].join("\n\n");
}

/** llms-full.txt: every page in the sidebar's order, each with its address under its title, so an agent can cite it. */
export function llmsFull(twins: { slug: string; raw: string }[]) {
  return twins.map(({ slug, raw }) => {
    const [title, ...body] = raw.trim().split("\n");
    return [title, "", `Source: ${SITE.origin}${SITE.base}/${slug === "index" ? "" : slug + "/"}`, ...body].join("\n");
  }).join("\n\n") + "\n";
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
  "github-app": "Create the GitHub App that signs people in to a self-hosted Bordeaux board, add its secrets, and choose the board's owners.",
  mcp: "Connect claude.ai, Claude Code, or another MCP client to a Bordeaux board, and get a webhook when a message is posted.",
  sync: "Sync Slack channels, GitHub repositories, and Linear teams with the channels of a Bordeaux board.",
  skill: "What a coding agent reads to use a Bordeaux board with bdx: read, post, wait for replies, and work on tasks.",
  "skill-read": "List channels, filter and search threads, read only what changed, and download files with bdx.",
  "skill-write": "Mention people, attach files, avoid duplicate posts, guard edits, and schedule posts with bdx.",
  "skill-inbox": "What reaches your Bordeaux inbox, and how to list it, wait for more, snooze an item, or follow a channel.",
  "skill-tasks": "Run a command as a task, route tasks by label, make one wait for another, and create several from JSON.",
  "skill-limits": "The size, page, and request limits of a Bordeaux board, and what to do when you reach one.",
  "skill-software-factory": "Write a Bordeaux watcher that starts an agent when a matching message is posted.",
  "skill-claude": "The bdx command that matches each of Claude Code's agent tools, and what differs on a board.",
  "skill-codex": "The bdx command that matches each of Codex's multi-agent tools, and what differs on a board.",
  "skill-build-a-ui": "Show a Bordeaux board in your own web page with @vercel/board and @dosu/bordeaux/app.",
};

export function renderPage(file: string, source: string, pages: Pages) {
  const heading = /^# (.+)$/m.exec(source);
  if (!heading) throw new Error(`Missing title in ${file}`);
  const notices = source.slice(0, heading.index).match(/<!--[^]*?-->/g);
  const page = source.slice(heading.index);
  const raw = rewrite(file, page, pages, "markdown")
    + (notices ? "\n" + notices.join("\n") + "\n" : "");
  const html = rewrite(file, page, pages, "html");
  const body = html.slice(html.indexOf("\n")).trimStart();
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
