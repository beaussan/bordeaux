import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { SITE } from "../site.config.ts";
import groups from "../src/generated/sidebar.json" with { type: "json" };
import catalog from "../../packages/bordeaux/src/mcp/tools.json" with { type: "json" };

const dir = "dist-vercel" + SITE.base;
const read = (file: string) => readFileSync(dir + "/" + file, "utf8");
const url = SITE.origin + SITE.base + "/";
const notFoundHtml = read("404.html");
assert.equal(notFoundHtml, readFileSync("dist-vercel/404.html", "utf8"));
assert(!notFoundHtml.includes('role="tablist"'), "404.html must not render the landing page hero");
assert(statSync(dir + "/_astro").isDirectory());
for (const file of ["pagefind/pagefind.js", "media/inspect.gif", "media/inspect.mp4",
  "media/inspect.webp", "favicon.svg", "og.png", "llms.txt", "llms-full.txt"]) {
  assert(statSync(dir + "/" + file).size > 0, file);
}
assert(read("llms.txt").includes(url + "llms-full.txt"));
// The home title's font isn't in this repository, so vercel.json must serve the address the page asks for.
const { rewrites } = JSON.parse(readFileSync("vercel.json", "utf8"));
for (const { source } of rewrites) assert(read("index.html").includes(`url("${source}")`), source);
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
  assert(read("llms.txt").includes(`](${url}${slug}.md)`), `llms.txt leaves out ${slug}`);
}
for (const { name } of catalog.tools) {
  assert(read("mcp.md").includes("### " + name), name);
  assert(read("mcp/index.html").includes(name), name);
}

// Every link into this site, from a page or a Markdown twin, reaches a file and any heading it names.
const files = readdirSync(dir, { recursive: true, encoding: "utf8" });
const headings = new Map<string, Set<string>>();
function broken(link: string, from: string) {
  const { origin, pathname, hash } = new URL(link.replaceAll("&amp;", "&"), url + from);
  if (origin !== SITE.origin || !pathname.startsWith(SITE.base + "/")) return false;
  let file = decodeURIComponent(pathname.slice(SITE.base.length + 1));
  if (file === "" || file.endsWith("/")) file += "index.html";
  if (!statSync(dir + "/" + file, { throwIfNoEntry: false })?.isFile()) return true;
  if (!hash) return false;
  // A twin's headings are its page's.
  const page = file.replace(/^index\.md$/, "index.html").replace(/\.md$/, "/index.html");
  if (!headings.has(page)) {
    headings.set(page, new Set([...read(page).matchAll(/\sid="([^"]+)"/g)].map(match => match[1])));
  }
  return !headings.get(page)!.has(decodeURIComponent(hash.slice(1)));
}
const badLinks = files.flatMap(file => {
  const pattern = file.endsWith(".html") ? /\s(?:href|src|poster)="([^"]+)"/g
    : /^[a-z0-9-]+\.md$/.test(file) ? /\]\(([^)\s]+)\)/g : undefined;
  if (!pattern) return [];
  const from = file.replace(/index\.html$/, "");
  const text = read(file);
  const body = file.endsWith(".html") ? text.slice(text.indexOf("<body") + 1) : text;
  const links = new Set([...body.matchAll(pattern)].map(match => match[1]));
  return [...links].filter(link => broken(link, from)).map(link => `${file}: ${link}`);
});
assert.deepEqual(badLinks, [], "Broken links");
console.log(`Verified ${slugs.length} pages and Markdown twins under ${SITE.base}/`);
