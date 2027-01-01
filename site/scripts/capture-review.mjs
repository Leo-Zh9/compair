// Takes the picture of the README from the running site: BASE=http://localhost:3000/ node scripts/capture-review.mjs [sample] [light|dark] [file]
// A sample can have a view of its own behind it, as in a link that Studio shares.
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const [sample = "openhand-prosthetic&cam=73,65,498,64,45,-13", theme = "light", file = fileURLToPath(new URL("../../docs/screenshots/review.png", import.meta.url))] = process.argv.slice(2);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 1.5, colorScheme: theme, reducedMotion: "reduce" });
await page.goto(new URL("studio/?sample=" + sample, process.env.BASE || "http://localhost:3000/").href);
await page.locator(".studio-stage canvas").waitFor({ timeout: 120_000 });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(5000); // the model comes in and is drawn sharp
await page.screenshot({ path: file });
await browser.close();
