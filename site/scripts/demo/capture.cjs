const { chromium } = require("playwright"),
  fs = require("fs");
(async () => {
  let b = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    let p = await b.newPage({
      viewport: { width: 1440, height: 810 },
      deviceScaleFactor: 2,
      reducedMotion: "reduce",
      permissions: ["clipboard-read", "clipboard-write"],
    });
    p.setDefaultTimeout(15000);
    p.on("pageerror", (e) => {
      throw e;
    });
    const capture = async (name) => {
      await p.mouse.move(1, 1);
      await p.waitForTimeout(650);
      await p.screenshot({ path: "cut/" + name + ".png" });
    };
    const act = async (name) => {
      let a = p.getByRole("button", { name, exact: true });
      console.log(name, await a.boundingBox());
      await a.click();
    };
    await p.goto((process.env.COMPAIR_DEMO_URL || "http://127.0.0.1:3000/") + "compare/?sample=gantry-review");
    await p.locator("canvas").waitFor();
    await capture("overview");
    console.log("rows", await p.getByRole("row").allTextContents());
    await p.getByLabel("Comparison mode").selectOption("split");
    await capture("plate");
    await act("Isolate");
    await capture("isolated");
    await act("Show all");
    await p
      .locator(".change")
      .filter({ hasText: /carriage.1/i })
      .click();
    await capture("moved");
    await p.locator(".change").filter({ hasText: /leg.3/i }).click();
    await capture("removed");
    await p
      .locator(".change")
      .filter({ hasText: /cable.guide/i })
      .first()
      .click();
    await capture("added");
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.getByRole("tab", { name: "BOM", exact: true }).click();
    await capture("bom");
    console.log("bom", await p.getByRole("row").allTextContents());
    await p.getByRole("tab", { name: /Parts/ }).click();
    await p.getByLabel("Filter parts").selectOption("unchanged");
    await capture("parts");
    await act("Hide matches");
    await capture("filtered");
    await act("Copy link");
    let link = await p.evaluate(() => navigator.clipboard.readText());
    fs.writeFileSync("share.txt", link);
    await capture("shared");
    await p.goto((process.env.COMPAIR_DEMO_URL || "http://127.0.0.1:3000/") + "compare/?sample=doomcube-frame");
    await p.locator("canvas").waitFor();
    await capture("doom");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
