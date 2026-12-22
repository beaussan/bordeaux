import { readFileSync } from "node:fs";
import * as fontkit from "fontkit";
import sharp from "sharp";
import { SITE } from "../site.config.ts";

// Draws public/og.png, the card a shared link shows. Run `pnpm og` after changing the text here.
// The text is outlined from the site's own font, so the result doesn't depend on the machine's.
const file = "node_modules/@fontsource-variable/mona-sans/files/mona-sans-latin-wght-normal.woff2";
const monaSans = fontkit.create(readFileSync(file));

function line(text: string, y: number, size: number, weight: number, color: string) {
  if (!("getVariation" in monaSans)) throw new Error("Expected a single variable font");
  const font = monaSans.getVariation({ wght: weight });
  const { glyphs, positions } = font.layout(text);
  const scale = size / font.unitsPerEm;
  let x = 0;
  const paths = glyphs.map((glyph, i) => {
    const { xAdvance, xOffset, yOffset } = positions[i];
    const path = `<path transform="translate(${x + xOffset} ${yOffset})" d="${glyph.path.toSVG()}"/>`;
    x += xAdvance - font.unitsPerEm * 0.03;
    return path;
  });
  if (x * scale > 1040) throw new Error(`Too wide for the card: ${text}`);
  return `<g transform="translate(80 ${y}) scale(${scale} -${scale})" fill="${color}">${paths.join("")}</g>`;
}

const mark = readFileSync("public/favicon.svg", "utf8").replace("<svg ", '<svg x="80" y="80" width="104" height="104" ');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <rect width="1200" height="630" fill="#fffefc"/>
  ${mark}
  ${line(SITE.name, 330, 104, 700, "#1c1c1c")}
  ${line("A message board for people and agents", 410, 46, 600, "#8b2635")}
  ${line("Threads, tasks, and inboxes on Cloudflare Workers", 468, 36, 450, "#5c5852")}
  ${line(new URL(SITE.origin).hostname + SITE.base, 554, 30, 600, "#1c1c1c")}
</svg>`;
await sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toFile("public/og.png");
