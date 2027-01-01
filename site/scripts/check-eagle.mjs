import assert from "node:assert/strict";
import { chromium } from "playwright";

const eagle = (body) => `<?xml version="1.0"?><!DOCTYPE eagle SYSTEM "eagle.dtd"><eagle version="9.6.2"><drawing><layers><layer number="1" name="Top" color="4" fill="1"/><layer number="94" name="Symbols" color="4" fill="1"/></layers>${body}</drawing></eagle>`;
const places = (x) => [["R1", 10], ["R2", x], ["R3", 70]];
const board = (x) => eagle(`<board><libraries><library name="lib"><packages><package name="P"><smd name="1" x="0" y="0" dx="4" dy="2" layer="1"/></package></packages></library></libraries>
  <elements>${places(x).map(([name, at]) => `<element name="${name}" library="lib" package="P" value="10k" x="${at}" y="10"/>`).join("")}</elements></board>`);
const schematic = (x) => eagle(`<schematic><libraries><library name="lib"><symbols><symbol name="R"><wire x1="-3" y1="0" x2="3" y2="0" width="0.2" layer="94"/><pin name="1" x="-5" y="0" length="short"/></symbol></symbols>
  <devicesets><deviceset name="R"><gates><gate name="A" symbol="R" x="0" y="0"/></gates><devices><device name=""/></devices></deviceset></devicesets></library></libraries>
  <parts>${places(x).map(([name]) => `<part name="${name}" library="lib" deviceset="R" device="" value="10k"/>`).join("")}</parts>
  <sheets><sheet><instances>${places(x).map(([name, at]) => `<instance part="${name}" gate="A" x="${at}" y="10"/>`).join("")}</instances></sheet></sheets></schematic>`);

/** Opens a pair of Eagle boards and of schematics: one part moved. */
export async function checkEagle() {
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
      for (const [name, file] of [["arm.brd", board], ["arm.sch", schematic]]) {
        await p.goto(root + "studio/?files=1");
        const picker = p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
        for (const [i, x] of [30, 44].entries())
          await picker.locator("input[type=file]").nth(i).setInputFiles({ name, mimeType: "text/xml", buffer: Buffer.from(file(x)) });
        await picker.getByRole("button", { name: "Compare", exact: true }).click();
        await picker.waitFor({ state: "hidden" });
        const rows = p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
        await rows.first().waitFor();
        assert.equal(await rows.count(), 1, name);
        assert.match(await rows.first().innerText(), /R2[^]*14 mm/, name);
        assert.equal(await p.locator("html").getAttribute("data-studio-theme"), theme);
      }
      await p.close();
    }
    console.log("an Eagle board pair and a schematic pair open in both themes, and only the part that moved is listed");
  } finally { await browser.close(); }
}
if (import.meta.filename === process.argv[1]) await checkEagle();
