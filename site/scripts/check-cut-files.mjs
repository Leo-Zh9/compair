import assert from "node:assert/strict";
import { chromium } from "playwright";

const svg = (x) => `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="60mm" viewBox="0 0 100 60"><g fill="none" stroke="red">
  <rect id="plate" x="5" y="5" width="90" height="50" rx="6"/><circle id="hole" cx="${x}" cy="30" r="8"/></g></svg>`;
const project = (x) => `<LightBurnProject FormatVersion="1"><Shape Type="Rect" CutIndex="0" W="90" H="50" Cr="6"><XForm>1 0 0 1 50 30</XForm></Shape>
  <Shape Type="Ellipse" CutIndex="1" Rx="8" Ry="8"><XForm>1 0 0 1 ${x} 30</XForm></Shape></LightBurnProject>`;

/** Opens a pair of each type of cut file: the plate stayed and the hole moved. */
export async function checkCutFiles() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    p.setDefaultTimeout(30000);
    for (const [name, file] of [["panel.svg", svg], ["panel.lbrn2", project]]) {
      await p.goto(root + "studio/?files=1");
      const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
      for (const [i, x] of [30, 42].entries())
        await picker.locator("input[type=file]").nth(i).setInputFiles({ name, mimeType: "text/xml", buffer: Buffer.from(file(x)) });
      await picker.getByRole("button", { name: "Compare", exact: true }).click();
      await picker.waitFor({ state: "hidden" });
      const rows = p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
      await rows.first().waitFor();
      assert.equal(await rows.count(), 1, name);
      await rows.first().click();
      await p.getByText("42, 30").first().waitFor();
    }
    console.log("an SVG pair and a LightBurn pair open, and only the moved hole is listed");
  } finally { await browser.close(); }
}
if (import.meta.filename === process.argv[1]) await checkCutFiles();
