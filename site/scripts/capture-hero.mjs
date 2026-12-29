// Saves the two still images of the homepage viewer from the viewer at rest: BASE=http://localhost:3000/ node scripts/capture-hero.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", deviceScaleFactor: 3 });
await page.addInitScript(() => {
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    return get.call(this, type, { ...options, preserveDrawingBuffer: true });
  };
});
await page.goto(process.env.BASE || "http://localhost:3000/");
await page.locator(".drawing[data-ready]").waitFor();
for (const [name, side, wipe] of [["head", "After", "100%"], ["base", "Before", "0%"]]) {
  await page.getByRole("button", { name: side, exact: true }).click();
  await page.waitForFunction((wipe) => document.querySelector(".drawing").style.getPropertyValue("--wipe") === wipe, wipe);
  const data = await page.locator(".drawing canvas").evaluate((canvas) => canvas.toDataURL("image/webp", 0.9));
  writeFileSync(fileURLToPath(new URL(`../public/media/jubilee-${name}.webp`, import.meta.url)), Buffer.from(data.split(",")[1], "base64"));
}
await browser.close();
