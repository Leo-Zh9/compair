// Makes every picture with the logo from media/mark.svg, media/hero.svg and the name. Run it after a change of one of them.
// It fits a mark of any proportions. Beside the name, the empty border around the drawing is cut off.
import { chromium } from "playwright";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SITE_NAME } from "../src/lib/site.ts";

const path = (name) => fileURLToPath(new URL("../" + name, import.meta.url));
const read = (name) => readFileSync(path(name), "utf8");
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });

// White on black, as on the site. Returns the box around what can be seen, the viewBox, and the drawing without its <svg>.
async function drawing(name) {
  const result = await page.evaluate(async (text) => {
    const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    if (root.localName !== "svg" || !root.hasAttribute("viewBox")) return "is not an SVG with a viewBox";
    const [x, y, width, height] = root.getAttribute("viewBox").trim().split(/[\s,]+/).map(Number);
    const scale = 1000 / Math.max(width, height);
    const picture = root.cloneNode(true);
    picture.setAttribute("width", width * scale);
    picture.setAttribute("height", height * scale);
    picture.setAttribute("color", "#fff");
    const image = new Image();
    image.src = "data:image/svg+xml," + encodeURIComponent(new XMLSerializer().serializeToString(picture));
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: width * scale, height: height * scale });
    const context = canvas.getContext("2d");
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let left = Infinity, top = Infinity, right = -1, bottom = -1;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(data[i], data[i + 1], data[i + 2]) < 8) continue;
      const column = (i / 4) % canvas.width, row = Math.floor(i / 4 / canvas.width);
      left = Math.min(left, column); right = Math.max(right, column + 1);
      top = Math.min(top, row); bottom = Math.max(bottom, row + 1);
    }
    if (right < 0) return "cannot be seen on black. Draw it in currentColor";
    // What the <svg> says about its contents, such as fill="none", has to stay with them.
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    for (const { name, value } of root.attributes)
      if (!/^(xmlns.*|viewBox|width|height|x|y|id|class|version|role|aria-.*|preserveAspectRatio|xml:space)$/.test(name)) group.setAttribute(name, value);
    group.append(...root.childNodes);
    const markup = new XMLSerializer().serializeToString(group).replace(/ xmlns="[^"]*"/g, "").replace(/\s*\n\s*/g, " ");
    return { box: [x + left / scale, y + top / scale, (right - left) / scale, (bottom - top) / scale].map((n) => +n.toFixed(2)), view: [x, y, width, height], markup };
  }, read(name));
  if (typeof result === "string") throw new Error(name + " " + result + ".");
  return result;
}

const heroFile = existsSync(path("media/hero.svg")) ? "media/hero.svg" : "media/mark.svg";
const mark = await drawing("media/mark.svg"), hero = await drawing(heroFile);
const hash = createHash("sha256").update(read("media/mark.svg") + read(heroFile) + SITE_NAME).digest("hex").slice(0, 12);
writeFileSync(path("src/components/logo.json"), JSON.stringify({ hash, viewBox: mark.box.join(" "), markup: mark.markup }, null, 2) + "\n");

// The icon keeps the border that the mark is drawn with.
const [x, y, width, height] = mark.view, number = (n) => +n.toFixed(3);
const scale = 57.6 / Math.max(width, height);
const move = [32 - (x + width / 2) * scale, 32 - (y + height / 2) * scale].map(number).join(" ");
writeFileSync(path("src/app/icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14"/>` +
  `<g color="#fff" transform="translate(${move}) scale(${number(scale)})">${mark.markup}</g></svg>\n`);

const font = readFileSync(path("node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2")).toString("base64");
await page.setContent(`<style>
  @font-face { font-family: Geist; src: url(data:font/woff2;base64,${font}); font-weight: 100 900 }
  body { margin: 0; height: 630px; background: #000; color: #fff; display: flex; align-items: center; justify-content: center; gap: 56px;
    font: 600 153.7px/1 Geist; letter-spacing: -.055em }
  svg { height: 250px; max-width: 340px; overflow: visible }
</style>
<svg viewBox="${hero.box.join(" ")}">${hero.markup}</svg>
<span>${SITE_NAME}</span>`);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: path("media/preview.png") });
await browser.close();
