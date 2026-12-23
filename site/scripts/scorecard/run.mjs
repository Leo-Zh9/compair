// Compares public files in the real page and writes down what a person sees there. It does not judge.
//   node scripts/scorecard/run.mjs OUT [--files] [--made FOLDER] [--part 2/15] [--only R01,R42] [--phone]
// The pairs are in pairs.json. Their files come from their own repositories, at fixed commits.
// With --files each file of files.json is compared with itself. With --made the pairs are those that made.py
// or broken.py wrote into a folder.
// BASE is the address of the site, and CHROMIUM_EXECUTABLE_PATH an installed browser.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { timeLimit } from "../../src/formats/limits.ts";
import { COLOR } from "../../src/types.ts";
import { sourceUrl, takePart, twice, visible } from "./judge.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { files: { type: "boolean" }, made: { type: "string" }, part: { type: "string", default: "1/1" }, only: { type: "string" }, phone: { type: "boolean" } },
});
const out = positionals[0];
if (!out) throw new Error("Name a folder for the results.");
mkdirSync(out, { recursive: true });
const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
const names = values.only?.split(",");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const here = (name) => read(new URL(name, import.meta.url));
const own = !values.files && !values.made;
const all = [
  ...(own ? here("pairs.json") : []), ...(values.files ? twice(here("files.json")) : []),
  ...(values.made ? read(join(values.made, "pairs.json")) : []),
];
const pairs = takePart(names ? all.filter((pair) => names.includes(pair.id)) : all, values.part);
if (!pairs.length) throw new Error("There is no pair to open.");
const viewport = values.phone ? { width: 390, height: 844 } : { width: 1280, height: 844 };
// Changes without a place in the model: other names, counts and assemblies.
const placeless = ["metadata_changed", "quantity_changed", "hierarchy_changed"].map((category) =>
  `rgb(${COLOR[category].match(/\w\w/g).map((part) => parseInt(part, 16)).join(", ")})`);

// A page that hangs costs its own pair only: not every call of the browser has a time limit.
async function within(seconds, work) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${seconds} s.`)), seconds * 1000);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function download(pair, side, again = true) {
  try {
    const response = await fetch(sourceUrl(pair, side), { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`status ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (again) return download(pair, side, false);
    throw new Error(`Could not load ${pair[side][1]} from ${pair.repo}: ${error.message}`);
  }
}

async function place(pair, side, folder) {
  const made = typeof pair[side] === "string";
  const path = made ? pair[side] : pair[side][1];
  const file = join(folder, side + "." + path.split(".").at(-1).toLowerCase());
  writeFileSync(file, made ? readFileSync(join(values.made, path)) : await download(pair, side));
  return file;
}

// The pixels of the 3D view that have the color of the selected row, whatever the light makes of it.
function countColor([picture, color]) {
  const hsv = (r, g, b) => {
    const most = Math.max(r, g, b);
    const range = most - Math.min(r, g, b);
    const hue = !range ? 0 : most === r ? (g - b) / range : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
    return [(hue * 60 + 360) % 360, most ? range / most : 0, most / 255];
  };
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onerror = reject;
    image.onload = () => {
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      const [wanted, strength] = hsv(...color.match(/\d+/g).map(Number));
      if (strength < 0.1) return resolve(0); // no color to look for
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [hue, saturation, value] = hsv(data[i], data[i + 1], data[i + 2]);
        const away = Math.abs(hue - wanted);
        if (saturation > 0.3 && value > 0.25 && Math.min(away, 360 - away) < 14) count++;
      }
      resolve(count);
    };
    image.src = "data:image/png;base64," + picture;
  });
}

// The camera takes a moment. Look until the color is there and stays, for eight seconds.
async function colored(page) {
  const color = await page.locator(".change[aria-pressed=true] i").first().evaluate((dot) => getComputedStyle(dot).backgroundColor);
  if (placeless.includes(color)) return null;
  const canvas = page.locator(".viewport canvas").first();
  // The caption below the model has a dot in the same color.
  await page.addStyleTag({ content: ".model-caption { visibility: hidden }" });
  let before = -1;
  let count = 0;
  for (const end = Date.now() + 8000; Date.now() < end; await page.waitForTimeout(300)) {
    count = await page.evaluate(countColor, [(await canvas.screenshot()).toString("base64"), color]);
    if (count && Math.abs(count - before) <= count / 20) break;
    before = count;
  }
  return count;
}

async function compare(page, files, hurried, patience) {
  await page.goto(root + "compare/?files=1");
  await page.locator(".file-dialog").waitFor();
  for (const [i, file] of files.entries()) await page.locator("input[type=file]").nth(i).setInputFiles(file);
  // The window refuses some files before it compares them.
  const refusal = await page.waitForFunction(() => {
    const button = [...document.querySelectorAll(".file-dialog button")].find((b) => b.textContent.trim() === "Compare in this browser");
    return button?.disabled ? document.querySelector(".file-status").textContent.trim() : button && "-";
  });
  const said = await refusal.jsonValue();
  if (said !== "-") return { answer: "refused", said, ms: 0, clicks: 0 };
  const start = Date.now();
  await page.getByRole("button", { name: "Compare in this browser", exact: true }).click();
  const end = await page.waitForFunction(() => {
    const dialog = document.querySelector(".file-dialog");
    const list = document.querySelector("#panel-changes");
    if (!dialog.open && list?.innerText.trim()) {
      const rows = list.querySelectorAll(".section-heading, .change").length;
      const lines = [...list.querySelectorAll(".list-heading span, .section-heading, .change")];
      return { answer: "compared", rows, said: rows ? lines.map((line) => line.innerText).join("; ") : list.innerText };
    }
    const said = document.querySelector(".file-status").textContent.trim();
    return dialog.open && !/Comparing/.test(dialog.innerText) && said && { answer: "refused", said };
  }, null, { timeout: patience, polling: 50 });
  const seen = { ...await end.jsonValue(), ms: Date.now() - start, clicks: 0 };
  if (seen.answer !== "compared") return seen;
  const rows = page.locator(".change");
  // One person reads first, and another clicks at once. The site opens its first change by itself.
  if (hurried && await rows.count() > 1) {
    await rows.nth(1).click();
    seen.clicks++;
    seen.colored = await colored(page);
    seen.lost = await rows.nth(1).getAttribute("aria-pressed") !== "true";
  } else await page.waitForTimeout(1000);
  const groups = page.locator(".section-heading button");
  if (seen.colored === undefined && seen.rows) {
    if (!await rows.count()) {
      await groups.first().click();
      seen.clicks++;
    }
    if (await page.locator(".change[aria-pressed=true]").count() === 0) {
      await rows.first().click();
      seen.clicks++;
    }
    seen.colored = await colored(page);
    // A click on the change that is open already goes closer to it.
    if (!seen.clicks && seen.colored !== null && seen.colored < visible) {
      seen.opening = seen.colored;
      await page.locator(".change[aria-pressed=true]").first().click();
      seen.clicks++;
      if (await page.locator(".change[aria-pressed=true]").count()) seen.colored = Math.max(seen.opening, await colored(page));
    }
  }
  await page.getByRole("tab", { name: "Report", exact: true }).click();
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: /Save JSON/ }).click();
  const { report: { changes, remarks = [] } } = JSON.parse(readFileSync(await (await saved).path(), "utf8"));
  seen.changes = changes.map(({ category, level, name, field }) => ({ category, level, name, field }));
  seen.remarks = remarks;
  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  return seen;
}

const launch = () => chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
});
let browser = await launch();
try {
  for (const pair of pairs) {
    const folder = mkdtempSync(join(tmpdir(), "pair-"));
    const context = await browser.newContext({
      viewport,
      reducedMotion: "reduce",
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const faults = [];
    const requests = [];
    page.on("pageerror", (error) => faults.push(error.message));
    page.on("crash", () => faults.push("The page crashed."));
    page.on("request", (request) => {
      const url = request.url();
      if (request.method() !== "GET" || !/^(blob|data):/.test(url) && !url.startsWith(root)) requests.push(request.method() + " " + url);
    });
    // The live site counts its visitors, and this is none.
    await page.route((url) => /\/script\.js$/.test(url.pathname) && !url.pathname.includes("/_next/"), (route) => route.abort());
    let seen = { answer: "no files" };
    try {
      const files = [await place(pair, "old", folder), await place(pair, "new", folder)];
      seen = { answer: "none" };
      // The page gives up by itself, and a large STEP file gets more time.
      const patience = timeLimit(files.reduce((sum, file) => sum + statSync(file).size, 0), true) + 30_000;
      seen = await within(patience / 1000 + 90, compare(page, files, Number(pair.id.match(/\d*$/)[0]) % 2 === 1, patience));
      await page.screenshot({ path: join(out, pair.id + ".png") });
    } catch (error) {
      faults.push(error.message.split("\n")[0]);
    }
    writeFileSync(join(out, pair.id + ".json"), JSON.stringify({ id: pair.id, width: viewport.width, ...seen, faults, requests }, null, 1));
    console.log(pair.id, seen.answer, seen.ms ?? "", ...faults);
    try {
      await within(20, context.close());
    } catch (error) {
      console.log(error.message, "The browser starts again.");
      browser.close().catch((late) => console.log(late.message));
      browser = await launch();
    }
    rmSync(folder, { recursive: true });
  }
} finally {
  await browser.close();
}
