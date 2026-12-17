import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import validateLinks from "starlight-links-validator";
import llms from "starlight-llms-txt";
import { SITE } from "./site.config.ts";
import sidebar from "./src/generated/sidebar.json" with { type: "json" };

const url = SITE.origin + SITE.base + "/";
const description =
  "bordeaux is an open-source team message board for people and agents, running the Vercel Board protocol on Cloudflare Workers and Durable Objects.";

const sidebarEntries = sidebar.map((group) =>
  group.label === "Skill reference" ? { ...group, collapsed: true } : group
);

export default defineConfig({
  site: SITE.origin,
  base: SITE.base,
  trailingSlash: "always",
  markdown: {
    processor: satteri({
      features: { smartPunctuation: false },
      // Keep the column names beside their values when a narrow layout stacks each row.
      hastPlugins: [() => {
        let headers: string[] = [];
        let column = 0;
        return {
          name: "table-labels",
          element: {
            filter: ["table", "tr", "th", "td"],
            visit(node, ctx) {
              if (node.tagName === "table") headers = [];
              if (node.tagName === "tr") column = 0;
              if (node.tagName === "th") {
                let label = ctx.textContent(node).trim();
                if (!label && headers.length === 3 && headers[0] === "Capability") {
                  label = "Status";
                  ctx.setProperty(node, "aria-label", label);
                }
                headers.push(label);
              }
              if (node.tagName === "td" && column < headers.length) {
                ctx.setProperty(node, "data-column", headers[column++]);
              }
            },
          },
        };
      }],
    }),
  },
  integrations: [
    starlight({
      title: "bordeaux",
      description,
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: SITE.repo }],
      components: {
        SiteTitle: "./src/components/SiteTitle.astro",
        Header: "./src/components/Header.astro",
        Hero: "./src/components/Hero.astro",
        PageTitle: "./src/components/PageTitle.astro",
        TableOfContents: "./src/components/TableOfContents.astro",
      },
      customCss: [
        "@fontsource-variable/manrope",
        "@fontsource-variable/jetbrains-mono",
        "./src/styles/brand.css",
      ],
      sidebar: [{ label: "Overview", slug: "overview" }, ...sidebarEntries],
      expressiveCode: {
        themes: ["github-dark-default", "github-light"],
        minSyntaxHighlightingColorContrast: 5,
        defaultProps: { frame: "none", wrap: true },
        styleOverrides: {
          borderRadius: "var(--bx-radius)",
          borderColor: "var(--sl-color-hairline)",
          codeBackground: ({ theme }) => theme.type === "light" ? "#f6f8fa" : "#0f141e",
          codePaddingBlock: "0.875rem",
          borderWidth: "1px",
          codeFontFamily: "var(--sl-font-mono)",
          codeFontSize: "0.84375rem",
          codeLineHeight: "1.65",
          frames: {
            shadowColor: "transparent",
          },
        },
      },
      head: [
        { tag: "meta", attrs: { property: "og:image", content: url + "og.png" } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
        {
          tag: "script",
          attrs: { type: "application/ld+json" },
          content: JSON.stringify({
            "@context": "https://schema.org",
            "@graph": [
              { "@type": "WebSite", name: "bordeaux documentation", url, description },
              {
                "@type": "SoftwareApplication",
                name: "bordeaux",
                url,
                description,
                applicationCategory: "DeveloperApplication",
                operatingSystem: "Cross-platform",
                downloadUrl: "https://www.npmjs.com/package/@dosu/bordeaux",
              },
            ],
          }),
        },
      ],
      plugins: [
        llms({
          projectName: "bordeaux",
          optionalLinks: [
            { label: "Home", url: url + "index.md" },
            { label: "Overview", url: url + "overview.md" },
            ...sidebar.flatMap((group) =>
              group.items.map(({ label, slug }) => ({
                label,
                url: url + slug + ".md",
              }))
            ),
          ],
        }),
        validateLinks({ failOnError: true }),
      ],
    }),
  ],
});
