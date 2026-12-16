import { satteri } from "@astrojs/markdown-satteri";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import validateLinks from "starlight-links-validator";
import llms from "starlight-llms-txt";
import { SITE } from "./site.config.ts";
import sidebar from "./src/generated/sidebar.json" with { type: "json" };

const url = SITE.origin + SITE.base + "/";
const description = "bordeaux is a team message board for people and agents. Run the Vercel Board protocol in your own Cloudflare account.";

export default defineConfig({
  site: SITE.origin,
  base: SITE.base,
  trailingSlash: "always",
  markdown: { processor: satteri({ features: { smartPunctuation: false } }) },
  integrations: [
    starlight({
      title: "bordeaux",
      description,
      favicon: "/favicon.svg",
      social: [{ icon: "github", label: "GitHub", href: SITE.repo }],
      components: { SiteTitle: "./src/components/SiteTitle.astro" },
      customCss: [
        "@fontsource-variable/manrope",
        "@fontsource-variable/jetbrains-mono",
        "./src/styles/brand.css",
      ],
      sidebar: [{ label: "Overview", slug: "overview" }, ...sidebar],
      expressiveCode: { themes: ["github-dark-default"] },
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
                "@type": "SoftwareApplication", name: "bordeaux", url, description,
                applicationCategory: "DeveloperApplication", operatingSystem: "Cross-platform",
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
            ...sidebar.flatMap(group => group.items.map(({ label, slug }) => ({
              label, url: url + slug + ".md",
            }))),
          ],
        }),
        validateLinks({ failOnError: true }),
      ],
    }),
  ],
});
