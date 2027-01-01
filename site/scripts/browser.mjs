import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// What the browser checks share.
export const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
// Chromium draws 3D without a graphics card, as on the computers that run the checks, or not at all.
export const SOFTWARE_3D = ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"];
export const NO_3D = ["--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"];

const LIMIT = 4; // minutes, more than twice the longest check

/** Runs a check in a browser of its own, which ends at the limit also when it hangs. An error takes along a picture of each page that is still open. */
export async function inBrowser(args, check) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", ...args] });
  browser.on("context", (context) => context.addInitScript(countDrawings));
  let limit;
  try {
    await Promise.race([check(browser), new Promise((_, reject) => {
      limit = setTimeout(() => reject(new Error(`not done after ${LIMIT} minutes`)), LIMIT * 60_000);
    })]);
  } catch (error) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const taken = await Promise.allSettled(pages.map((page) => page.screenshot({ timeout: 5000 })));
    error.pictures = taken.flatMap(({ value }) => value ?? []);
    throw error;
  } finally {
    clearTimeout(limit);
    await browser.close(); // kills a browser that does not answer within 30 seconds
  }
}

// Runs in each page before its own scripts.
function countDrawings() {
  const proto = WebGL2RenderingContext.prototype, { clear } = proto;
  window.drawings = 0;
  proto.clear = function (...args) { window.drawings++; return clear.apply(this, args); };
}

/** Waits until the view is there and nothing in it moves. It is drawn only while it changes, so then a few frames pass without a drawing. */
export const still = (p) => p.waitForFunction((seen) => {
  seen.frames = window.drawings && window.drawings === seen.drawings ? seen.frames + 1 : 0;
  seen.drawings = window.drawings;
  return seen.frames >= 8;
}, { drawings: 0, frames: 0 });

export const fixture = (name) => fileURLToPath(new URL("../public/examples/" + name, import.meta.url));
// The samples that the menu lists, in its order. The first one opens when an address names none.
export const SAMPLES = ["Satellite Circuit", "RC Race Car", "Blade Server", "Bionic Hand"];
// Studio's window for files and pull requests, and the state after it has compared.
export const picker = (p) => p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
export const ready = async (p) => {
  await p.locator(".studio-progress-hud").waitFor({ state: "hidden" });
  await p.locator(".studio-share-btn:enabled").waitFor();
};
// The menu under the name of what is open: its files, recent comparisons and samples.
export const opened = (p) => p.locator(".studio-open-trigger");
export const openMenu = (p) => p.getByRole("menu", { name: "Recent and samples" });
export const changeFiles = async (p) => {
  await opened(p).click();
  await openMenu(p).getByRole("menuitem", { name: /^(Change files|Choose another file)/ }).click();
};
export const chooseSample = async (p, name) => {
  await opened(p).click();
  await openMenu(p).getByRole("menuitemradio", { name, exact: true }).click();
};
export const openPicker = async (p, tab = "Your files") => {
  const button = p.locator(".studio-new-btn");
  await button.waitFor();
  // An address can open the window itself, at any moment, and it then covers the button. So no pointer clicks it.
  if (!await picker(p).isVisible()) await button.dispatchEvent("click");
  await picker(p).getByRole("tab", { name: tab }).click();
};
export const chooseFiles = async (p, files) => {
  await openPicker(p);
  const slots = picker(p).locator("input[type=file]");
  for (const [i, file] of files.entries()) {
    if (i > 1 && await slots.count() <= i) await picker(p).getByRole("button", { name: "Add version", exact: true }).click();
    await slots.nth(i).setInputFiles(file);
  }
  await picker(p).getByRole("button", { name: /^Compare( \d versions)?$/ }).click();
};
export const compareFiles = async (p, files) => {
  await chooseFiles(p, files);
  await picker(p).waitFor({ state: "hidden" });
  await ready(p);
};
export const openPull = async (p, link) => {
  await openPicker(p, "Pull request");
  await picker(p).getByRole("textbox", { name: "GitHub pull request URL" }).fill(link);
  await picker(p).getByRole("button", { name: "Open pull request" }).click();
};
/** The label of a new file: one of them is "After", several are numbered. */
export const newFile = (i, what) => new RegExp(`^${i === 1 ? "(After|Version 1)" : `Version ${i}`} ${what}`);
// A row of the list, or the row of a group that is closed
export const found = (p) => p.locator(".studio-list-scroll").locator(".studio-list-row, .studio-group-main-btn").first();
export const listed = (p) => p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
export const collapse = async (p) => { // the inspector covers a phone after the window becomes small
  // It becomes a dialog, or stops being one, a moment after the new size.
  await p.waitForFunction(() => {
    const panel = document.querySelector(".studio-panel");
    return !panel || (panel.ariaModal === "true") === matchMedia("(max-width: 900px)").matches;
  });
  const inspector = p.getByRole("dialog", { name: "Inspector" });
  if (!await inspector.count()) return;
  await inspector.getByRole("button", { name: "Collapse inspector", exact: true }).click();
  await inspector.waitFor({ state: "detached" });
};
/** The inspector is over the view after the window became small. It takes the focus a moment after it is there. */
export const drawer = (p) => p.waitForFunction(() => {
  const first = [...document.querySelectorAll('.studio-panel[role="dialog"] button:enabled')].find((button) => button.checkVisibility());
  return first && first === document.activeElement;
});
export const textFile = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
/** Shows only one group of changes. */
export const onlyGroup = async (p, name) => {
  await p.getByRole("button", { name: "Filter changes by category" }).click();
  await p.getByRole("button", { name: `Only ${name}`, exact: true }).click();
  await p.keyboard.press("Escape");
  await p.getByRole("dialog", { name: "Change categories" }).waitFor({ state: "hidden" });
};
export const linkOf = async (p) => {
  await p.locator(".studio-share-btn").click();
  const link = await p.getByLabel("Shareable link").inputValue();
  await p.getByRole("button", { name: "Close share dialog" }).click();
  return link;
};
// A plate, 200 x 100, with one hole that grows
export const drawingPair = (...radii) => (radii.length ? radii : [10, 15]).map((radius, i) => textFile(`plate-${i + 1}.dxf`, ["0", "SECTION", "2", "ENTITIES",
  "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "200", "20", "0", "10", "200", "20", "100", "10", "0", "20", "100",
  "0", "CIRCLE", "5", "B", "8", "0", "10", "50", "20", "50", "40", radius, "0", "ENDSEC", "0", "EOF"].join("\n")));
