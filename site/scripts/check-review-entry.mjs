import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { parsePreview } from "../src/lib/githubPreview.ts";

/** Every address of a review, today's and earlier ones, opens in Studio with its files and view. */
export async function checkReviewEntry() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const [base, head] = ["a", "b"].map(c => c.repeat(40));
  const plate = (radius, by = 1) => ["0", "SECTION", "2", "ENTITIES", "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", 200 * by, "20", "0", "10", 200 * by, "20", 100 * by, "10", "0", "20", 100 * by, "0", "CIRCLE", "5", "B", "8", "0", "10", 50 * by, "20", 50 * by, "40", radius * by, "0", "ENDSEC", "0", "EOF"].join("\n");
  const mesh = height => `o part\nv 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 1 4 3\n`;
  const text = (name, content) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
  const arms = await Promise.all([1, 2].map(async i => text(`arm-v${i}.urdf`, await readFile(new URL(`../public/examples/arm-v${i}.urdf`, import.meta.url)))));
  const q = new URLSearchParams({ repo: "owner/review-entry", pr: "12", run: "3", base, head, unit: "mm", t: "0.15", index: "2" });
  const pairs = [["cad/part.obj", "cad/part.obj"], ["robot/arm.urdf", "robot/arm.urdf"], ["plan/old.dxf", "plan/new.dxf"]];
  for (const [old, next] of pairs) { q.append("old", old); q.append("new", next); }
  const errors = [];
  const newPage = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
    const p = await context.newPage();
    p.setDefaultTimeout(30000);
    p.on("pageerror", e => errors.push(e.message));
    return p;
  };
  const ready = async p => {
    await p.locator(".studio-progress-hud").waitFor({ state: "hidden" });
    await p.locator(".studio-share-btn:enabled").waitFor();
  };
  const picker = p => p.getByRole("dialog", { name: /^(New comparison|Change files)$/ });
  const btn = (p, name) => p.getByRole("button", { name, exact: true });
  const pressed = (p, name) => btn(p, name).getAttribute("aria-pressed");
  const rows = p => p.getByRole("group", { name: "Detected changes" }).locator("[data-review-change]");
  const chosen = p => rows(p).and(p.locator("[aria-pressed=true]"));
  const choose = async (p, files) => {
    await p.locator(".studio-new-btn").waitFor();
    await p.waitForTimeout(300); // an address can open the window itself
    if (!await picker(p).isVisible()) await p.locator(".studio-new-btn").click();
    for (const [i, file] of files.entries()) {
      if (i > 1 && await picker(p).locator("input[type=file]").count() <= i) await btn(picker(p), "Add version").click();
      await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
    }
    await picker(p).getByRole("button", { name: /^Compare( \d versions)?$/ }).click();
  };
  const compare = async (p, files) => {
    await choose(p, files);
    await picker(p).waitFor({ state: "hidden" });
    await ready(p);
  };
  const share = async p => {
    await btn(p, "Share link").click();
    const link = await p.getByLabel("Shareable link").inputValue();
    await btn(p, "Close share dialog").click();
    return link;
  };
  // The controls round the camera a little.
  const sameView = (...links) => {
    const [a, b] = links.map(link => {
      const url = new URL(link), cam = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get("cam").split(",").map(Number);
      return { rest: link.replace(/cam=[^&]*/, ""), cam };
    });
    assert.equal(a.rest, b.rest);
    a.cam.forEach((value, i) => assert.ok(Math.abs(value - b.cam[i]) < 0.01, `${a.cam} is not ${b.cam}`));
  };
  const drawing = p => p.getByRole("region", { name: "Drawing view" });
  try {
    const p = await newPage();
    const requests = [];
    let releaseRobot;
    let robotGate = new Promise(resolve => { releaseRobot = resolve; });
    p.on("request", r => { if (/raw\.githubusercontent\.com|\/samples\/|private\.obj/.test(r.url())) requests.push(r.url()); });
    for (const [i, commit] of [base, head].entries()) {
      const robot = arms[i].buffer.toString()
        .replace('<link name="forearm">', '<link name="forearm"><visual><geometry><mesh filename="private.obj"/></geometry></visual>');
      const body = [mesh(20 + i * 4), robot, plate(10 + i * 5)];
      for (const [j, paths] of pairs.entries()) {
        await p.route(`https://raw.githubusercontent.com/owner/review-entry/${commit}/${paths[i]}`, async route => {
          if (j === 1) await robotGate;
          await route.fulfill({ body: body[j], headers: { "access-control-allow-origin": "*" } });
        });
      }
    }
    const urls = index => [[base, 0], [head, 1]].map(([sha, side]) => `https://raw.githubusercontent.com/owner/review-entry/${sha}/${pairs[index][side]}`).sort();
    const scope = p.getByRole("region", { name: "Pull request review scope" }), file = scope.locator(".studio-pr-scope-file");
    const pinned = () => parsePreview(new URLSearchParams(new URL(p.url()).hash.slice(1)));
    const showsPair = async index => {
      await file.filter({ hasText: pairs[index][1].split("/").at(-1) }).waitFor();
      await ready(p);
      await rows(p).first().waitFor();
      assert.equal(await scope.getByRole("status").textContent(), `Pair ${index + 1} of 3 listed`);
      await drawing(p).waitFor({ state: index === 2 ? "visible" : "detached" });
      const current = pinned();
      assert.equal(current.index, index);
      assert.deepEqual(current.files, parsePreview(q).files);
      assert.deepEqual([current.base, current.head, current.settings.tolerance], [base, head, 0.15]);
      assert.ok(new URL(p.url()).pathname.endsWith("/studio/"));
    };
    const pick = async index => {
      await p.locator(".studio-open-trigger").click();
      await p.getByRole("menuitem", { name: /^(Change files|Choose another file)/ }).click();
      await picker(p).locator("#studio-pr-file").selectOption(String(index));
    };
    const closePicker = () => picker(p).waitFor({ state: "hidden" });

    // The selected drawing, rather than the first model, is shown, from every address that a comment had.
    for (const address of ["studio/?preview=1#", "studio/?preview=1&review=pair#", "compare/?preview=1#"]) {
      requests.length = 0;
      await p.goto("about:blank");
      await p.goto(root + address + q);
      await showsPair(2);
      assert.deepEqual(requests.sort(), urls(2), address);
    }
    const drawingView = p.getByRole("application", { name: /Drawing, arrow keys move/ });
    await btn(p, "Wipe").click();
    await drawingView.press("ArrowRight");
    await p.waitForTimeout(300);
    const link = await share(p), view = new URLSearchParams(new URL(link).search + "&" + new URL(link).hash.slice(1));
    const cam = view.get("cam").split(",").map(Number);
    assert.ok(Math.hypot(cam[0] - cam[3], cam[1] - cam[4]) < 0.001 * Math.abs(cam[2] - cam[5]), "drawing remains top-down");
    await p.goto("about:blank");
    await p.goto(link);
    await showsPair(2);
    assert.equal(await pressed(p, "Wipe"), "true");
    await p.waitForTimeout(500);
    sameView(await share(p), link);

    // Another pair is loaded over it. What is held back or no longer wanted is never shown.
    requests.length = 0;
    await pick(1);
    await p.waitForTimeout(300);
    assert.equal(await file.textContent(), "new.dxf", "the old review stays until the new one is there");
    releaseRobot();
    await showsPair(1);
    await closePicker();
    // The list of samples loads them early, which is no source for this pair.
    assert.deepEqual(requests.filter(url => !url.includes("/samples/")).sort(), urls(1), "only the pinned robot revisions are fetched");
    await p.getByRole("tab", { name: "Report" }).click();
    await p.getByText("Schematic view. External mesh paths and scales are compared. Referenced files stay unopened.", { exact: true }).waitFor();
    await p.getByRole("tab", { name: /^Changes/ }).click();
    await pick(0);
    await showsPair(0);
    await closePicker();
    await p.reload();
    await showsPair(0);
    for (const [width, height] of [[320, 568], [375, 667], [390, 844], [568, 320], [834, 1194]]) {
      await p.setViewportSize({ width, height });
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}x${height} page fits`);
      const strip = await scope.evaluate(el => [el.scrollWidth - el.clientWidth, el.getBoundingClientRect().height]);
      assert.ok(strip[0] <= 0 && strip[1] >= 30, `${width}x${height} scope strip fits ${strip}`);
    }
    await p.setViewportSize({ width: 1280, height: 900 });
    console.log("every pair of a pull request opens in Studio, from today's and earlier links");

    for (const address of ["studio/?sample=unknown", "studio/?preview=1#repo=invalid", "compare/?sample=unknown", "studio/?review=other"]) {
      requests.length = 0;
      await p.goto("about:blank");
      await p.goto(root + address);
      await p.getByRole("alert").getByText(/sample does not exist|Invalid GitHub preview link|Unknown review type/).waitFor();
      assert.deepEqual(requests, [], `${address} never silently fetches another source`);
    }
    for (const sample of ["doomcube-frame", "stealthchanger-sb-backplate", "gantry-review"]) for (const address of ["studio/?sample=", "compare/?view=overlay&sample="]) {
      await p.goto(root + address + sample);
      await ready(p);
      await rows(p).first().waitFor();
      assert.ok(requests.some(url => url.includes(`/samples/${sample}/`)));
    }
    // Earlier links retain modes, slider, tabs and cameras, but cannot bind numbered changes or parts.
    const camera = "0,-400,100,0,0,50";
    for (const [link, mode, selected, wanted] of [
      [`view=wipe&tab=changes&pos=30&change=2&wipeCam=${camera},1`, "Wipe", 0, { mode: "wipe", pos: "30", cam: camera }],
      [`view=split&tab=about&change=2&baseCam=1,2,3,4,5,6&headCam=${camera}&unlinked=1`, "Side by side", 0, { layout: "split", tab: "about", sync: "0", cam: camera }],
      ["view=overlay&tab=parts&only=3,4&part=3", "Overlay", 0, { mode: "overlay", tab: "parts" }],
      ["view=wipe&hide=1,2", "Wipe", 0, { mode: "wipe" }],
    ]) {
      await p.goto("about:blank");
      await p.goto(root + "compare/?sample=stealthburner-cw2&" + link);
      await ready(p);
      assert.equal(await pressed(p, mode), "true", link);
      await p.waitForTimeout(500);
      const now = new URL(await share(p)).searchParams;
      for (const [key, value] of Object.entries(wanted)) assert.equal(now.get(key), value, `${key} of ${link}`);
      await p.getByText("This earlier link uses change or part numbers that cannot be matched to this report. Select the changes and parts again.", { exact: true }).waitFor();
      assert.equal(now.has("hide"), false);
      assert.equal(now.has("sel"), false);
      assert.equal(await p.getByText(/^\d+ hidden/).count(), 0);
      if (/tab=changes/.test(link)) assert.equal(await chosen(p).count(), selected);
    }
    console.log("links of the earlier viewer open in Studio with their view");

    // A link for local files opens nothing until the same files are chosen, on another computer too.
    const digest = file => createHash("sha256").update(file.buffer).digest("hex");
    const plans = [10, 15].map((radius, i) => text(`plan-${i}.dxf`, plate(radius)));
    const parts = [20, 24, 28].map((height, i) => text(`local-${i}.obj`, mesh(height)));
    for (const files of [arms, plans, parts]) {
      const s = await newPage();
      await s.goto(root + "studio/?files=1");
      await compare(s, files);
      await rows(s).first().click();
      await btn(s, "Single view").click();
      await btn(s, "Wipe").click();
      await btn(s, "Share link").click();
      await s.getByLabel("GitHub issue or pull request").fill("https://github.com/owner/repo/issues/7");
      await btn(s, "Close share dialog").click();
      const shared = await share(s), hash = new URLSearchParams(new URL(shared).hash.slice(1));
      assert.equal(new URL(shared).search, "?files=1", "the fragment is not sent to the site");
      assert.equal(hash.get("pair"), files.map(digest).join("-"));
      for (const { name } of files) assert.ok(!shared.includes(name.split(".")[0]), "no file name in a link");
      await s.context().close();
      const other = await newPage();
      await other.goto(shared);
      await picker(other).getByText("Choose the files of this link, in the same order, to restore its view.").waitFor();
      assert.equal(await other.locator("canvas").count(), 0);
      await choose(other, files.toReversed());
      await picker(other).getByRole("alert").getByText("This link needs the files that it was made with, in the same order.").waitFor();
      await compare(other, files);
      assert.equal(await pressed(other, "Wipe"), "true");
      assert.equal(await chosen(other).count(), 1);
      assert.equal(await other.getByRole("link", { name: /Issue|issue/ }).getAttribute("href"), "https://github.com/owner/repo/issues/7");
      await other.waitForTimeout(500);
      sameView(await share(other), shared);
      // Without the link, any files will do.
      await other.goto("about:blank");
      await other.goto(shared);
      await btn(picker(other), "Ignore the link").click();
      await compare(other, files.toReversed());
      await rows(other).first().waitFor();
      assert.equal(await chosen(other).count(), 0);
      await other.context().close();
    }
    // The same from the earlier viewer, which had one unit for each file and a camera for each mode
    const pair = parts.slice(0, 2).map(digest).join("-");
    for (const address of ["studio/?review=pair&files=1", "compare/?files=1"]) {
      await p.goto("about:blank");
      await p.goto(root + address + `#pair=${pair}&units=cm,mm,0.2&view=wipe&tab=changes&pos=40&change=0&wipeCam=${camera}`);
      await picker(p).getByText("Choose the files of this link").waitFor();
      for (const [i, file] of parts.slice(0, 2).entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
      await picker(p).locator(".studio-comparison-settings summary").click();
      assert.equal(await picker(p).getByLabel("Before file units").inputValue(), "cm");
      assert.equal(await picker(p).getByLabel("After file units").inputValue(), "mm");
      assert.equal(await picker(p).getByLabel("Surface threshold (mm)").inputValue(), "0.2");
      await compare(p, []);
      await p.waitForTimeout(1000);
      const now = new URLSearchParams(new URL(await share(p)).hash.slice(1));
      assert.deepEqual([now.get("mode"), now.get("pos"), now.get("sel"), now.get("cam")], ["wipe", "40", null, camera]);
    }
    // A drawing that states no unit has the one of the link, and its decisions belong to that unit.
    const inches = text("in.dxf", plate(10)), stated = text("stated.dxf", "0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n" + plate(10));
    const inMm = text("mm.dxf", plate(10, 25.4));
    for (const [files, units, flagged] of [[[inMm, inches], "mm,in"], [[inMm, stated], "mm,cm"], [plans, "in,in", "false"], [plans, "mm,mm", "false"], [plans, "in,in", "true"]]) {
      await p.goto("about:blank");
      await p.goto(root + `compare/?files=1#pair=${files.map(digest).join("-")}&units=${units},0.15&view=wipe&change=0`);
      await picker(p).getByText("Choose the files of this link").waitFor();
      for (const [i, file] of files.entries()) await picker(p).locator("input[type=file]").nth(i).setInputFiles(file);
      await picker(p).locator(".studio-comparison-settings summary").click();
      const labels = ["Before", "After"].map(name => picker(p).getByLabel(name + " file units (if unspecified)"));
      assert.deepEqual(await Promise.all(labels.map(label => label.inputValue())), units.split(","));
      await compare(p, []);
      await drawing(p).waitFor();
      assert.equal(await rows(p).count(), flagged ? 1 : 0, `${files[1].name} with ${units}`);
      assert.equal(new URLSearchParams(new URL(p.url()).hash.slice(1)).get("units"), units + ",0.15,auto");
      if (flagged) {
        await rows(p).first().click();
        assert.equal(await pressed(p, "Flag"), flagged, units);
      }
      if (flagged === "false" && units === "in,in") await btn(p, "Flag").click();
    }
    console.log("links for local files hold the view and need the same files");

    // The pull request that a job summary links from stays with the files, also over a reload.
    const pull = "https://github.com/owner/review-entry/pull/12";
    for (const address of ["studio/?files=1", "studio/?review=pair&files=1", "compare/?files=1"]) for (const files of [parts.slice(0, 2), plans]) {
      const source = () => p.getByRole("link", { name: "Open pull request" }).getAttribute("href");
      await p.goto("about:blank");
      await p.goto(root + address + "#source=" + pull);
      await picker(p).waitFor();
      assert.equal(await source(), pull);
      await compare(p, files);
      assert.equal(await source(), pull);
      const local = new URL(p.url()), hash = new URLSearchParams(local.hash.slice(1));
      assert.equal(local.search, "?files=1");
      assert.deepEqual([...hash.keys()].sort(), ["source", "units"]);
      await p.reload(); // the files are still there, so the comparison opens again
      await ready(p);
      assert.equal(await picker(p).count(), 0);
      assert.equal(await source(), pull);
      assert.equal(p.url(), local.href);
    }
    // An unrelated fragment does not reload an open review, and dropped drawings are compared like chosen ones.
    await rows(p).first().click();
    await btn(p, "Flag").click();
    await p.evaluate(() => { location.hash = "inert"; });
    await p.waitForTimeout(250);
    assert.equal(await pressed(p, "Flag"), "true");
    await p.goto(root + "studio/?files=1");
    await btn(picker(p), "Close modal").click();
    const dropped = await p.evaluateHandle(texts => {
      const transfer = new DataTransfer();
      texts.forEach((text, i) => transfer.items.add(new File([text], `drop-${i}.dxf`)));
      return transfer;
    }, [plate(10), plate(15)]);
    await p.locator(".studio-root").dispatchEvent("drop", { dataTransfer: dropped });
    if (await picker(p).isVisible()) await picker(p).getByRole("button", { name: "Compare", exact: true }).click();
    await ready(p);
    await drawing(p).waitFor();
    assert.deepEqual(errors, []);
    console.log("a linked pull request stays with local files");
  } finally {
    await browser.close();
  }
}
