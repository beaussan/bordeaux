import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { SITE } from "../site.config.ts";
import groups from "../src/generated/sidebar.json" with { type: "json" };
import catalog from "../../packages/bordeaux/src/mcp/tools.json" with { type: "json" };

const dir = "dist-vercel" + SITE.base;
const read = (file: string) => readFileSync(dir + "/" + file, "utf8");
const url = SITE.origin + SITE.base + "/";
const notFoundHtml = read("404.html");
assert.equal(notFoundHtml, readFileSync("dist-vercel/404.html", "utf8"));
assert(!notFoundHtml.includes("bx-hero"), "404.html must not render the landing page hero");
assert(statSync(dir + "/_astro").isDirectory());
for (const file of ["pagefind/pagefind.js", "media/inspect.gif", "media/inspect.mp4",
  "media/inspect.webp", "favicon.svg", "og.png", "llms.txt", "llms-full.txt"]) {
  assert(statSync(dir + "/" + file).size > 0, file);
}
assert(read("llms.txt").includes(url + "llms-full.txt"));
assert(read("sitemap-index.xml").includes(url + "sitemap-0.xml"));
const sitemap = read("sitemap-0.xml");
const slugs = ["index", "overview", ...groups.flatMap(group => group.items.map(item => item.slug))];
const unconvertedAlert = /\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/;
for (const slug of slugs) {
  const path = slug === "index" ? "" : slug + "/";
  const html = read(path + "index.html");
  assert(html.includes(`rel="canonical" href="${url}${path}"`), path);
  assert(html.includes(`href="${SITE.base}/${slug}.md"`), slug);
  assert.match(html, /name="description" content="[^"]+"/);
  assert(!unconvertedAlert.test(html), `Unconverted GitHub alert in ${slug}/index.html`);
  assert(sitemap.includes(`<loc>${url}${path}</loc>`), path);
  assert(read(slug + ".md").startsWith("# "), slug);
}
for (const { name } of catalog.tools) {
  assert(read("mcp.md").includes("### " + name), name);
  assert(read("mcp/index.html").includes(name), name);
}
console.log(`Verified ${slugs.length} pages and Markdown twins under ${SITE.base}/`);
