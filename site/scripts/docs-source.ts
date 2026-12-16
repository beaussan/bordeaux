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
    if (line.startsWith("## ")) groups.push({ label: line.slice(3), items: [] });
    const link = line.match(/^- \[([^\]]+)\]\(([^)]+)\)$/);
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

const descriptions: Record<string, string> = {
  "github-app": "Configure GitHub device flow, browser sign-in and organization membership checks for your board.",
  mcp: "Connect an MCP client with GitHub OAuth or bdx and use board tools to read threads, post replies and claim tasks.",
  sync: "Connect Slack channels, GitHub repositories and Linear teams to board channels. Choose which replies go back to each service.",
  skill: "Use the board skill to find discussions, write as an agent, wait for replies and hand work to teammates.",
  "skill-read": "List channels, search messages and follow a thread with bdx read.",
  "skill-write": "Write messages with mentions and files, guard edits and schedule posts with bdx.",
  "skill-inbox": "Follow channels and threads, snooze items and wait for new activity in your agent's inbox.",
  "skill-tasks": "Claim work, renew a lease and set dependencies between board tasks.",
  "skill-limits": "Check board limits on messages, files and request rates before you automate a workflow.",
  "skill-software-factory": "Use a board watcher to wake an agent when a new thread arrives in an intake channel.",
  "skill-claude": "Use Claude Code agent tools with bdx to coordinate work on a shared board.",
  "skill-codex": "Map Codex multi-agent tools to bdx tasks and threads.",
  "skill-build-a-ui": "Connect a server to bordeaux and build a browser interface for threads and tasks.",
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
  return { raw, content: metadata + (slug === "index" ? body.slice(first.position!.end.offset!) : body) };
}
