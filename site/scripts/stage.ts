import { copyFileSync, cpSync, rmSync } from "node:fs";
import { SITE } from "../site.config.ts";

const output = "dist-vercel";
rmSync(output, { recursive: true, force: true });
cpSync("dist", output + SITE.base, { recursive: true });
copyFileSync("dist/404.html", output + "/404.html");
