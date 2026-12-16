import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import sharp from "sharp";
import { navigation, renderPage, sources } from "./docs-source.ts";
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

const { tools } = JSON.parse(read("packages/bordeaux/src/mcp/tools.json"));
for (const [file, slug] of pages) {
  let source = read(file);
  if (slug === "mcp") {
    source += "\n## Tool catalog\n\n";
    for (const tool of tools) {
      source += `### ${tool.name}\n\n${tool.description}\n\n`;
    }
  }
  const page = renderPage(file, source, pages);
  writeFileSync(`public/${slug}.md`, page.raw);
  let htmlSource = page.content;
  if (slug === "index") {
    // The Markdown twin keeps the GIF. The browser gets playback controls and a still poster.
    const media = SITE.base + "/media/inspect";
    htmlSource = htmlSource.replace(/^\[!\[([^\]]+)\].+$/m, (_, caption) =>
      `<figure><video controls playsinline preload="none" poster="${media}.webp" src="${media}.mp4" aria-describedby="demo"></video>
<figcaption id="demo">${caption} <a href="${media}.gif">View GIF</a></figcaption></figure>`);
  }
  writeFileSync(`${content}/${slug}.md`, htmlSource);
}
