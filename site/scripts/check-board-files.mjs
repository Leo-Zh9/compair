import assert from "node:assert/strict";
import { chromium } from "playwright";

const pad = (x, y) => `X${x * 1e6}Y${y * 1e6}D03*\n`;
const gerber = (x) => `%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,1*%\n%ADD11R,8X5*%\nD11*\n${pad(10, 10)}${pad(x, 30)}${pad(70, 10)}D10*\nG01*\nX10000000Y10000000D02*\nX70000000Y10000000D01*\nM02*\n`;
const drill = (x) => `M48\nMETRIC\nT1C3.0\n%\nT1\nX10.0Y10.0\nX${x}.0Y30.0\nX70.0Y10.0\nM30\n`;

/** Opens a pair of Gerber and of drill files: one pad or hole moved. */
export async function checkBoardFiles() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const theme of ["light", "dark"]) {
      const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      await p.addInitScript((value) => localStorage.setItem("compair:prefs:v1", JSON.stringify({ theme: value })), theme);
      p.setDefaultTimeout(30000);
      for (const [name, file] of [["top.gtl", gerber], ["board.drl", drill]]) {
        await p.goto(root + "studio/?files=1");
        const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
        for (const [i, x] of [30, 44].entries())
          await picker.locator("input[type=file]").nth(i).setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(file(x)) });
        await picker.getByRole("button", { name: "Compare", exact: true }).click();
        await picker.waitFor({ state: "hidden" });
        const rows = p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
        await rows.first().waitFor();
        assert.equal(await rows.count(), 1, name);
        await rows.first().click();
        await p.getByText("44, 30").first().waitFor();
        assert.equal(await p.locator("html").getAttribute("data-studio-theme"), theme);
      }
      await p.close();
    }
    console.log("a Gerber pair and a drill pair open in both themes, and only what moved is listed");
  } finally { await browser.close(); }
}
if (import.meta.filename === process.argv[1]) await checkBoardFiles();
