import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { SITE } from "../site.config.ts";
import { homeGroups, llmsFull, llmsIndex, navigation, renderPage, sources } from "./docs-source.ts";

const files = ["docs", "skills"].flatMap(dir =>
  readdirSync("../" + dir, { recursive: true, encoding: "utf8" }).map(file => dir + "/" + file));
const pages = sources(files);
const read = (file: string) => readFileSync("../" + file, "utf8");
const sidebar = navigation(read("docs/README.md"), pages);
const content = "src/content/docs";
rmSync(content, { recursive: true, force: true });
mkdirSync(content, { recursive: true });
mkdirSync("src/generated", { recursive: true });
writeFileSync("src/generated/sidebar.json", JSON.stringify(sidebar, null, 2));
for (const file of readdirSync("public")) {
  if (file.endsWith(".md")) rmSync("public/" + file);
}
cpSync("../docs/media", "public/media", { recursive: true });
// The demo's last frame shows the whole thread, so it's the video's poster.
const demo = "public/media/inspect.gif";
const { pages: frames = 1 } = await sharp(demo).metadata();
await sharp(demo, { page: frames - 1, limitInputPixels: false }).webp().toFile("public/media/inspect.webp");

const twins = new Map<string, string>();
const { tools } = JSON.parse(read("packages/bordeaux/src/mcp/tools.json"));
for (const [file, slug] of pages) {
  let source = read(file);
  if (slug === "mcp") {
    source += "\n## Tool catalog\n\n";
    source += `The remote MCP server exposes ${tools.length} board tools matching the Vercel Board MCP specification.\n\n`;
    source += "| Tool | Summary |\n| --- | --- |\n";
    for (const tool of tools) {
      const firstSentence = tool.description.split(/\.\s+/)[0].replace(/\|/g, "\\|").trim();
      const summary = firstSentence.endsWith(".") ? firstSentence : firstSentence + ".";
      source += `| [\`${tool.name}\`](#${tool.name}) | ${summary} |\n`;
    }
    source += "\n";
    for (const tool of tools) {
      source += `### ${tool.name}\n\n${tool.description}\n\n`;
    }
  }
  const page = renderPage(file, source, pages);
  twins.set(slug, page.raw);
  writeFileSync(`public/${slug}.md`, page.raw);
  writeFileSync(`${content}/${slug}.md`, page.content);
  if (slug === "index") writeFileSync("src/generated/home.json", JSON.stringify(homeGroups(page.content), null, 2));
}
const link = (label: string, slug: string) => `[${label}](${SITE.base}/${slug}/)`;
writeFileSync(`${content}/404.md`, `---
title: Page not found
template: splash
editUrl: false
pagefind: false
hero:
  tagline: There is no page at this address. It may have moved.
---

Search the docs, or start from one of these pages:

- ${link("Documentation overview", "overview")}
- ${link("Quickstart", "quickstart")}
- ${link("CLI reference", "cli")}
- ${link("MCP server", "mcp")}
`);
const order = ["index", "overview", ...sidebar.flatMap(group => group.items.map(item => item.slug))];
writeFileSync("public/llms.txt", llmsIndex(twins.get("overview")!));
writeFileSync("public/llms-full.txt", llmsFull(order.map(slug => ({ slug, raw: twins.get(slug)! }))));
