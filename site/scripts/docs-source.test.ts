import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { convertAlerts, extractHomeCards, navigation, renderPage, sources } from "./docs-source.ts";
import { SITE } from "../site.config.ts";

const pages = new Map([["docs/start.md", "start"], ["PARITY.md", "parity"]]);
const index = "## Guides\n- [Parity](../PARITY.md): Compare Vercel and Cloudflare.\n- [Start](start.md)";

test("sidebar follows the index and rejects missing, duplicate and unknown pages", () => {
  assert.deepEqual(navigation(index, pages), [
    { label: "Guides", items: [{ label: "Parity", slug: "parity" }, { label: "Start", slug: "start" }] },
  ]);
  assert.throws(() => navigation("## Empty", pages), /unlisted.*start.md/i);
  assert.throws(() => navigation(index + "\n- [Again](start.md)", pages), /duplicate/i);
  assert.throws(() => navigation(index + "\n- [Typo](typo.md)", pages), /typo.md/);
});

test("the repository index covers every public page", () => {
  const files = ["docs", "skills"].flatMap(dir =>
    readdirSync("../" + dir, { recursive: true, encoding: "utf8" }).map(f => dir + "/" + f));
  const actual = sources(files);
  navigation(readFileSync("../docs/README.md", "utf8"), actual);
  for (const file of ["docs/hosted.md", "docs/release.md"]) assert(!actual.has(file));
  assert(actual.has("skills/board/SKILL.md"));
  assert(actual.has("PARITY.md"));
  assert.throws(() => navigation(readFileSync("../docs/README.md", "utf8"), sources([...files, "docs/new.md"])), /Unlisted page: docs\/new.md/);
});

test("rewrite Markdown links relative to the source and leave examples alone", () => {
  const example = "[ref](../PARITY.md)";
  const source = [
    "---", "name: board", "---", "# Start", "", "Run `bdx` on your board.", "",
    "[matrix](../PARITY.md#sync) [release](release.md) [url](https://example.org)",
    "`" + example + "`", "~~~md", example, "~~~",
  ].join("\n");
  const { raw, content } = renderPage("docs/start.md", source, pages);
  assert.match(content, /description: "Run bdx on your board."/);
  assert(!content.includes("name: board"));
  assert(raw.startsWith("# Start"));
  assert(raw.includes("/bordeaux/parity/#sync"));
  assert(raw.includes(SITE.repo + "/blob/main/docs/release.md"));
  assert(raw.includes("https://example.org"));
  assert.equal(raw.split(example).length, 3);
  assert.throws(() => renderPage("docs/start.md", "# Start\n\n[bad](typo.md)", pages), /typo.md/);
});

test("a skill page keeps its attribution and resolves reference links", () => {
  const file = "skills/board/SKILL.md";
  const routes = sources([file, "skills/board/references/tasks.md"]);
  const source = "<!-- Adapted from upstream -->\n# Work\n\nRead [tasks](references/tasks.md).";
  const page = renderPage(file, source, routes);
  assert(page.raw.includes("<!-- Adapted from upstream -->"));
  assert(page.content.includes("/bordeaux/skill-tasks/"));
  assert(page.content.includes(SITE.repo + "/edit/main/" + file));
});

test("GitHub alert blockquotes convert to Starlight directives and guard edge cases", () => {
  const md = [
    "> [!WARNING]",
    "> Keep `BORDEAUX_DEV` disabled in production.",
    "",
    "````md",
    "```",
    "> [!NOTE]",
    "> Stay literal inside nested code blocks.",
    "````",
    "",
    "> [!TIP]",
    "> :::nested",
    "> Keep outer directive balanced.",
  ].join("\n");
  const converted = convertAlerts(md, "test.md");
  assert(converted.includes(":::caution[Warning]\nKeep `BORDEAUX_DEV` disabled in production.\n:::"));
  assert(converted.includes("> [!NOTE]\n> Stay literal inside nested code blocks."));
  assert(converted.includes("::::tip\n:::nested\nKeep outer directive balanced.\n::::"));
  assert.throws(() => convertAlerts("   > [!IMPORTANT]\n   > Indented alert.", "bad.md"), /Indented GitHub alert/);
});

test("extractHomeCards reads guide entries from home.md", () => {
  const sample = "# Home\n\nIntro.\n\n## Core guides\n\n- [Join a board](/bordeaux/quickstart/): Sign in and post.\n";
  assert.deepEqual(extractHomeCards(sample), [
    { title: "Join a board", href: "/bordeaux/quickstart/", description: "Sign in and post." },
  ]);
});
