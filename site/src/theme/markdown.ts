import type { satteri } from "@astrojs/markdown-satteri";

type Plugin = NonNullable<NonNullable<Parameters<typeof satteri>[0]>["hastPlugins"]>[number];

/** Repeats each column's name in `data-column`, so a narrow layout can stack the rows. */
const tableLabels: Plugin = () => {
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
          // A column of symbols has no visible name.
          if (!label && headers.length > 0) {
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
};

/** Keeps names such as `--no-sync` and `BOARD_TOKEN` on one line. Split, they read as something else. */
const wholeWords: Plugin = {
  name: "whole-words",
  element: {
    filter: ["code"],
    visit(node, ctx) {
      const parent = ctx.parent(node);
      if (parent.type === "element" && parent.tagName === "pre") return;
      const words = ctx.textContent(node).split(/(\s+)/);
      const whole = (word: string) => /^(?=.*[-_])[\w-]{1,24}$/.test(word);
      if (!words.some(whole)) return;
      ctx.setField(node, "children", words.map((value) => {
        const text = { type: "text" as const, value };
        return whole(value)
          ? { type: "element" as const, tagName: "span", properties: { className: ["whole"] }, children: [text] }
          : text;
      }));
    },
  },
};

/** The markup theme.css needs from Markdown. */
export const hastPlugins = [tableLabels, wholeWords];
