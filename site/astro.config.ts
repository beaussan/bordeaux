import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import validateLinks from "starlight-links-validator";
import { SITE } from "./site.config.ts";
import sidebar from "./src/generated/sidebar.json" with { type: "json" };
import { hastPlugins } from "./src/theme/markdown.ts";

const url = SITE.origin + SITE.base + "/";
const { description } = SITE;
const publisher = { "@type": "Organization", name: "Dosu", url: "https://dosu.dev/" };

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
      hastPlugins,
    }),
  },
  integrations: [
    starlight({
      title: SITE.name,
      description,
      favicon: "/favicon.svg",
      components: {
        SiteTitle: "./src/theme/SiteTitle.astro",
        Header: "./src/theme/Header.astro",
        Sidebar: "./src/theme/Sidebar.astro",
        PageTitle: "./src/theme/PageTitle.astro",
        TableOfContents: "./src/theme/TableOfContents.astro",
        Hero: "./src/components/Hero.astro",
        MarkdownContent: "./src/components/MarkdownContent.astro",
      },
      customCss: [
        "@fontsource-variable/mona-sans",
        "@fontsource-variable/jetbrains-mono",
        "./src/theme/theme.css",
        "./src/styles/accent.css",
      ],
      sidebar: [{ label: "Overview", slug: "overview" }, ...sidebarEntries],
      expressiveCode: {
        // Light goes second: theme.css prints the second theme's colors.
        themes: ["github-dark-default", "github-light"],
        minSyntaxHighlightingColorContrast: 5.5,
        defaultProps: { frame: "none", wrap: false },
        styleOverrides: {
          borderRadius: "var(--dosu-radius)",
          borderColor: "var(--sl-color-hairline)",
          codeBackground: ({ theme }) => theme.type === "light" ? "#f9f8f5" : "#161616",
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
              { "@type": "WebSite", name: "Bordeaux documentation", url, description, publisher },
              {
                "@type": "SoftwareApplication",
                name: SITE.name,
                url,
                description,
                applicationCategory: "DeveloperApplication",
                operatingSystem: "Cross-platform",
                publisher,
                downloadUrl: "https://www.npmjs.com/package/@dosu/bordeaux",
              },
            ],
          }),
        },
      ],
      plugins: [
        validateLinks({ failOnError: true }),
      ],
    }),
  ],
});
