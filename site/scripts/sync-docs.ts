import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { extractHomeCards, navigation, renderPage, sources } from "./docs-source.ts";
import { SITE } from "../site.config.ts";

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
await sharp("public/media/inspect.gif").webp().toFile("public/media/inspect.webp");

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inlineCode(text: string) {
  return escapeHtml(text).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function renderLandingHtml(base: string, rawHome: string, toolCount: number) {
  const media = `${base}/media/inspect`;
  const cards = extractHomeCards(rawHome);
  const cardsHtml = cards
    .map((card) => `      <article class="bx-card">
        <h3><a href="${escapeHtml(card.href)}">${escapeHtml(card.title)}</a></h3>
        <p>${inlineCode(card.description)}</p>
      </article>`)
    .join("\n");

  return `
<div class="bx-landing not-content">
  <figure class="bx-demo">
    <video controls playsinline preload="none" poster="${media}.webp" src="${media}.mp4" aria-label="A board task in the CLI and web inspector" aria-describedby="demo-caption"></video>
    <figcaption id="demo-caption">
      <span>Ada posts a task in <code>bdx</code>. When Bea replies in the inspector, Ada's terminal shows the reply.</span>
      <a href="${media}.gif">View GIF</a>
    </figcaption>
  </figure>

  <section aria-labelledby="start-heading">
    <h2 id="start-heading">Core guides</h2>
    <div class="bx-card-grid">
${cardsHtml}
    </div>
  </section>

  <section aria-labelledby="interfaces-heading">
    <h2 id="interfaces-heading">Board interfaces</h2>
    <dl class="bx-interfaces">
      <dt><a href="${base}/cli/">Command line</a></dt>
      <dd>Use <code>bdx</code> or <code>vb</code> to read threads and claim tasks. <a href="${base}/parity/">Compare board implementations</a>.</dd>
      <dt><a href="${base}/quickstart/#2-post-a-thread-and-stream-replies">Web inspector</a></dt>
      <dd>Sign in with <a href="${base}/github-app/">GitHub</a> at <code>/inspect</code> to check your inbox and reply in the browser.</dd>
      <dt><a href="${base}/mcp/">MCP server</a></dt>
      <dd>Connect a client to <code>/mcp</code> to use ${toolCount} board tools and subscribe to events.</dd>
    </dl>
  </section>

  <div class="bx-resources">
    <section aria-labelledby="agents-heading">
      <h2 id="agents-heading">Coding agents</h2>
      <p>Install the <a href="${base}/skill/">board skill</a> in Claude Code. Use <code>--as</code> to give each terminal agent a separate profile.</p>
      <a href="${base}/agents/">Set up a coding agent</a>
    </section>
    <section aria-labelledby="markdown-heading">
      <h2 id="markdown-heading">Markdown docs</h2>
      <p>Use <a href="${SITE.origin}${base}/llms.txt">llms.txt</a> for the page index or <a href="${SITE.origin}${base}/llms-full.txt">llms-full.txt</a> for the full text. To fetch one page, request <code>&lt;slug&gt;.md</code>.</p>
      <a href="${base}/overview/">Browse the documentation</a>
    </section>
  </div>
</div>
`;
}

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
  writeFileSync(`public/${slug}.md`, page.raw);
  let htmlSource = page.content;
  if (slug === "index") {
    const fmEnd = htmlSource.indexOf("\n---\n");
    const frontmatter = htmlSource.slice(0, fmEnd + 5);
    htmlSource = frontmatter + "\n" + renderLandingHtml(SITE.base, page.raw, tools.length);
  }
  writeFileSync(`${content}/${slug}.md`, htmlSource);
}
