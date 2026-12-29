import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { parsePreview } from "../src/lib/githubPreview.ts";

export async function checkReviewEntry() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const [base, head] = ["a", "b"].map(c => c.repeat(40));
  const plate = radius => ["0", "SECTION", "2", "ENTITIES", "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "200", "20", "0", "10", "200", "20", "100", "10", "0", "20", "100", "0", "CIRCLE", "5", "B", "8", "0", "10", "50", "20", "50", "40", radius, "0", "ENDSEC", "0", "EOF"].join("\n");
  const mesh = height => `o part\nv 0 0 0\nv 20 0 0\nv 0 20 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 1 4 3\n`;
  const q = new URLSearchParams({ repo: "owner/review-entry", pr: "12", run: "3", base, head, unit: "mm", t: "0.15", index: "2" });
  const pairs = [["cad/part.obj", "cad/part.obj"], ["robot/arm.urdf", "robot/arm.urdf"], ["plan/old.dxf", "plan/new.dxf"]];
  for (const [old, next] of pairs) { q.append("old", old); q.append("new", next); }
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", permissions: ["clipboard-write", "clipboard-read"] });
    p.setDefaultTimeout(30000);
    const requests = [], errors = [];
    let releaseRobot;
    let robotGate = new Promise(resolve => { releaseRobot = resolve; });
    p.on("pageerror", e => errors.push(e.message));
    p.on("request", r => { if (r.url().includes("raw.githubusercontent.com") || r.url().includes("/samples/") || r.url().includes("private.obj")) requests.push(r.url()); });
    for (const [i, commit] of [base, head].entries()) {
      const robot = (await readFile(new URL(`../public/examples/arm-v${i + 1}.urdf`, import.meta.url), "utf8"))
        .replace('<link name="forearm">', '<link name="forearm"><visual><geometry><mesh filename="private.obj"/></geometry></visual>');
      const body = [mesh(20 + i * 4), robot, plate(10 + i * 5)];
      for (const [j, paths] of pairs.entries()) {
        await p.route(`https://raw.githubusercontent.com/owner/review-entry/${commit}/${paths[i]}`, async route => {
          if (j === 1) await robotGate;
          await route.fulfill({ body: body[j], headers: { "access-control-allow-origin": "*" } });
        });
      }
    }
    const entry = p.locator(".review-shell[data-canonical-review]");
    const row = p.locator(".change").first();
    const nav = p.getByRole("navigation", { name: "Changed files" });
    const source = index => parsePreview(new URLSearchParams(new URL(p.url()).hash.slice(1))).index === index;
    const verifyPair = async (index, label) => {
      await entry.waitFor();
      await entry.getByText(label, { exact: true }).waitFor();
      assert.equal(await entry.getByRole("region", { name: "Pull request review scope" }).getByRole("status").textContent(), `Pair ${index + 1} of 3 listed`);
      // The header reflects the selected file before its comparison installs.
      // Only the result title attribute is bound to the installed report.
      await entry.locator(`#result h2[title="${pairs[index][1].split("/").at(-1)}"]`).waitFor();
      await row.waitFor();
      assert.equal(await nav.getByRole("button").nth(index).getAttribute("aria-pressed"), "true");
      assert.ok(source(index));
      const current = parsePreview(new URLSearchParams(new URL(p.url()).hash.slice(1)));
      assert.deepEqual(current.files, parsePreview(q).files);
      assert.equal(current.base, base); assert.equal(current.head, head);
      assert.equal(current.settings.tolerance, 0.15);
      assert.equal(new URL(p.url()).searchParams.get("review"), "pair");
      assert.equal(await p.getByRole("link", { name: "Open workbench" }).count(), 0);
    };
    // The actual selected drawing, rather than the first model, is rendered.
    await p.goto(root + "studio/?preview=1#" + q);
    await verifyPair(2, "Drawing review");
    console.log("selected drawing loaded");
    assert.deepEqual(requests.filter(u => u.includes("raw.githubusercontent.com")).sort(), [
      `https://raw.githubusercontent.com/owner/review-entry/${base}/plan/old.dxf`,
      `https://raw.githubusercontent.com/owner/review-entry/${head}/plan/new.dxf`,
    ].sort());
    const drawingView = p.getByRole("application", { name: /Drawing, arrow keys move/ });
    await drawingView.waitFor();
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await p.getByRole("button", { name: "Fit", exact: true }).click();
    // The drawer mounts before the renderer has committed its camera. A real
    // keyboard pan and repeated copy wait for the camera to reach the link.
    await drawingView.focus();
    await p.keyboard.press("ArrowRight");
    let share;
    for (let attempt = 0; attempt < 10; attempt++) {
      await p.waitForTimeout(250);
      await p.locator(".copy-view").click();
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      if (copied) {
        share = new URL(copied);
        if (new URLSearchParams(share.hash.slice(1)).has("wipeCam")) break;
      }
    }
    assert.ok(share && new URLSearchParams(share.hash.slice(1)).has("wipeCam"), "drawing camera is exported");
    assert.match(share.pathname, /\/studio\/$/);
    assert.equal(share.searchParams.get("review"), "pair");
    const view = new URLSearchParams(share.hash.slice(1));
    assert.equal(view.get("index"), "2");
    const cam = view.get("wipeCam").split(",").map(Number);
    assert.ok(Math.hypot(cam[0] - cam[3], cam[1] - cam[4]) < 0.001 * Math.abs(cam[2] - cam[5]), "drawing remains top-down");
    await p.goto(share.href);
    await verifyPair(2, "Drawing review");
    await nav.getByRole("button").nth(1).click();
    await entry.getByText("Robot review", { exact: true }).waitFor();
    assert.equal(await row.count(), 0, "the old drawing report must not be shown for the loading robot pair");
    assert.equal(await entry.locator('#result h2[title="new.dxf"]').count(), 0);
    releaseRobot();
    await verifyPair(1, "Robot review");
    console.log("robot selected");
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    await p.getByRole("tabpanel", { name: "Report" }).getByText("Schematic view. External mesh paths and scales are compared. Referenced files stay unopened.", { exact: true }).waitFor();
    assert.deepEqual(requests.filter(url => url.includes("/robot/arm.urdf")).sort(), [
      `https://raw.githubusercontent.com/owner/review-entry/${base}/robot/arm.urdf`,
      `https://raw.githubusercontent.com/owner/review-entry/${head}/robot/arm.urdf`,
    ].sort(), "only the pinned robot revisions are fetched");
    assert.ok(!requests.some(url => url.includes("private.obj")), "referenced mesh is not fetched");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await nav.getByRole("button").nth(0).click();
    await verifyPair(0, "Model review");
    console.log("model selected in pair reader");
    // Hold an older pair in flight, choose another file, then let the older
    // replies arrive. Neither its report nor its limitation note may install.
    robotGate = new Promise(resolve => { releaseRobot = resolve; });
    const pendingRobot = Promise.all([base, head].map(commit => p.waitForRequest(
      `https://raw.githubusercontent.com/owner/review-entry/${commit}/robot/arm.urdf`)));
    await nav.getByRole("button").nth(1).click();
    await pendingRobot;
    await nav.getByRole("button").nth(0).click();
    releaseRobot();
    await verifyPair(0, "Model review");
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    assert.equal(await p.getByRole("tabpanel", { name: "Report" }).getByText(/Schematic view/).count(), 0);
    assert.equal(await entry.locator('#result h2[title="arm.urdf"]').count(), 0);
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await p.reload();
    await verifyPair(0, "Model review");
    await p.getByRole("button", { name: "Dark mode" }).click();
    await entry.locator("xpath=.").waitFor();
    assert.equal(await entry.getAttribute("data-studio-theme"), "dark");
    for (const [width, height, view] of [[320, 568, 90], [375, 667, 100], [390, 844, 200], [568, 320, 100], [834, 1194, 450]]) {
      await p.setViewportSize({ width, height });
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}x${height} page fits`);
      const bad = await entry.locator(".studio-topbar").evaluate(el => [...el.querySelectorAll(":scope > div > a, :scope > div > button")].flatMap(control => {
        const b = control.getBoundingClientRect();
        return b.width > 0 && b.left >= 0 && b.right <= innerWidth + 1 ? [] : [[control.textContent, control.getAttribute("aria-label"), b.x, b.width, b.y, b.height, getComputedStyle(control).display]];
      }));
      assert.deepEqual(bad, [], `${width}x${height} top bar controls fit`);
      const strip = await entry.locator(".studio-pr-scope").evaluate(el => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight, el.getBoundingClientRect().height]);
      assert.ok(strip[0] <= 0 && strip[1] <= 0 && strip[2] >= 30, `${width}x${height} scope strip fits ${strip}`);
      const tall = await entry.locator(".viewport").evaluate(el => el.getBoundingClientRect().height);
      assert.ok(tall >= view, `${width}x${height} view is ${tall}px tall`);
    }
    await p.setViewportSize({ width: 1280, height: 900 });
    const modelOnly = new URLSearchParams(q);
    modelOnly.delete("old"); modelOnly.delete("new"); modelOnly.set("index", "0");
    modelOnly.append("old", pairs[0][0]); modelOnly.append("new", pairs[0][1]);
    await p.goto(root + "studio/?preview=1#" + modelOnly);
    await p.locator(".studio-root .studio-share-btn:enabled").waitFor();
    assert.equal(await entry.count(), 0, "model-only still opens native Studio");
    await p.goto(root + "compare/?preview=1#" + q);
    await row.waitFor();
    assert.equal(await entry.count(), 0, "old compatibility route remains its own reviewer");
    assert.ok(source(2));
    const canonicalLink = p.getByRole("link", { name: "Open review in Studio" });
    const samePair = new URL(await canonicalLink.getAttribute("href"), root);
    assert.equal(samePair.hash, new URL(p.url()).hash);
    assert.equal(samePair.searchParams.get("review"), "pair");
    await p.locator(".copy-view").click();
    assert.match(new URL(await p.evaluate(() => navigator.clipboard.readText())).pathname, /\/compare\/$/);

    await p.goto(root + "studio/?sample=doomcube-frame");
    await entry.waitFor();
    await row.waitFor();
    assert.ok(requests.some(url => url.includes("/samples/doomcube-frame/")));
    for (const address of ["studio/?sample=unknown", "studio/?preview=1#repo=invalid", "compare/?sample=unknown"]) {
      requests.length = 0;
      await p.goto(root + address);
      await p.getByText(/sample does not exist|Invalid GitHub preview link/).first().waitFor();
      assert.deepEqual(requests, [], `${address} never silently fetches another source`);
    }
    // A fresh PR starts with a model, but its complete mixed file list selects
    // the canonical pair reader before the first file is compared.
    await p.route("https://api.github.com/repos/owner/review-entry/pulls/12", route => route.fulfill({
      json: { base: { sha: base }, head: { sha: head } }, headers: { "access-control-allow-origin": "*" },
    }));
    await p.route(`https://api.github.com/repos/owner/review-entry/compare/${base}...${head}?per_page=1`, route => route.fulfill({
      json: { merge_base_commit: { sha: base }, files: pairs.map(([old, next]) => ({ status: old === next ? "modified" : "renamed", filename: next, previous_filename: old })) },
      headers: { "access-control-allow-origin": "*" },
    }));
    const openPull = async () => {
      const dlg = p.getByRole("dialog", { name: "Files and versions" });
      await dlg.waitFor();
      await dlg.getByRole("tab", { name: "Pull request" }).click();
      await dlg.getByRole("textbox", { name: "GitHub pull request URL" }).fill("https://github.com/owner/review-entry/pull/12");
      await dlg.getByRole("button", { name: "Open pull request" }).click();
    };
    await p.goto(root + "studio/?files=1");
    await openPull();
    await verifyPair(0, "Model review");
    const legacyNative = new URLSearchParams(q); legacyNative.set("index", "0");
    await p.goto(root + "studio/?preview=1&layout=single&mode=wipe#" + legacyNative);
    await p.locator(".studio-root .studio-share-btn:enabled").waitFor();
    assert.equal(await entry.count(), 0, "explicit original native view survives");
    assert.equal(new URL(p.url()).searchParams.get("mode"), "wipe");

    // A local review cannot be reloaded by an inert hash or unloaded by a
    // public mixed PR that might fail in the other reader.
    await p.goto(root + "studio/?files=1");
    const local = p.getByRole("dialog", { name: "Files and versions" });
    for (const [i, height] of [20, 24].entries()) await local.locator("input[type=file]").nth(i).setInputFiles({
      name: `local-${i}.obj`, mimeType: "text/plain", buffer: Buffer.from(mesh(height)),
    });
    await local.getByRole("button", { name: "Compare", exact: true }).click();
    await p.locator(".studio-root .studio-share-btn:enabled").waitFor();
    await p.locator(".studio-list-row").first().click();
    const flag = p.getByRole("button", { name: "Flag", exact: true });
    await flag.click();
    await p.evaluate(() => { location.hash = "inert"; });
    await p.waitForTimeout(250);
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    await p.locator(".studio-files-trigger").click();
    await local.waitFor();
    assert.equal(await local.locator(".studio-file-slot[data-filled=true]").count(), 2);
    await openPull();
    const separate = local.getByRole("link", { name: /Open review in Studio/ });
    await separate.waitFor();
    const separateUrl = new URL(await separate.getAttribute("href"), root);
    assert.equal(separateUrl.searchParams.get("review"), "pair");
    assert.equal(parsePreview(new URLSearchParams(separateUrl.hash.slice(1))).index, 0);
    assert.equal(await separate.getAttribute("target"), "_blank");
    assert.match(p.url(), /studio\/\?files=1#inert$/);
    await p.context().route("https://raw.githubusercontent.com/**", route => route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } }));
    const popup = p.waitForEvent("popup");
    await separate.click();
    const failed = await popup;
    await failed.getByText(/GitHub could not provide both public revisions/).waitFor();
    await failed.close();
    await local.getByRole("button", { name: "Close modal" }).click();
    assert.equal(await flag.getAttribute("aria-pressed"), "true");
    await p.getByRole("button", { name: "Share link", exact: true }).click();
    const localSaved = p.waitForEvent("download");
    await p.getByRole("button", { name: "Save JSON", exact: true }).click();
    const localReport = JSON.parse(await readFile(await (await localSaved).path(), "utf8"));
    assert.equal(localReport.title, "local-0.obj → local-1.obj");
    assert.ok(Object.values(localReport.review).includes("investigate"));
    await p.context().unroute("https://raw.githubusercontent.com/**");
    // The same canonical entry still has a meaningful report without WebGL.
    await p.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type, ...args) {
        return type === "webgl" || type === "webgl2" ? null : get.call(this, type, ...args);
      };
    });
    await p.goto(root + "studio/?preview=1#" + q);
    await verifyPair(2, "Drawing review");
    await p.getByText("3D view is not available in this browser. The list of changes works without it.").waitFor();
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    const saved = p.waitForEvent("download");
    await p.getByRole("button", { name: "Save JSON ↓", exact: true }).click();
    const exported = JSON.parse(await readFile(await (await saved).path(), "utf8"));
    assert.equal(exported.source, "https://github.com/owner/review-entry/pull/12");
    assert.ok(exported.report.changes.length > 0);
    // Studio passes robot descriptions and drawings on, with the files already chosen.
    await p.goto(root + "studio/?files=1");
    for (const i of [1, 2]) await local.locator("input[type=file]").nth(i - 1).setInputFiles({
      name: `arm-v${i}.urdf`, mimeType: "text/xml", buffer: await readFile(new URL(`../public/examples/arm-v${i}.urdf`, import.meta.url)),
    });
    await local.getByRole("button", { name: "Compare", exact: true }).click();
    await entry.locator('#result h2[title="arm-v1.urdf → arm-v2.urdf"]').waitFor();
    await entry.getByText("Robot review", { exact: true }).waitFor();
    assert.equal(new URL(p.url()).searchParams.get("review"), "pair");
    await p.getByRole("button", { name: /Compare files/ }).click();
    assert.deepEqual(await p.locator(".file-dialog .file-name").allTextContents(), ["arm-v1.urdf", "arm-v2.urdf"]);
    await p.goto(root + "studio/?files=1");
    await local.getByRole("button", { name: "Close modal" }).click();
    const drawings = await p.evaluateHandle(texts => {
      const transfer = new DataTransfer();
      texts.forEach((text, i) => transfer.items.add(new File([text], `plan-${i}.dxf`)));
      return transfer;
    }, [plate(10), plate(15)]);
    await p.locator(".studio-root").dispatchEvent("drop", { dataTransfer: drawings });
    await entry.locator('#result h2[title="plan-0.dxf → plan-1.dxf"]').waitFor();
    await entry.getByText("Drawing review", { exact: true }).waitFor();
    // The pull request that a job summary links from stays with the files, whichever view reads them.
    const pull = "https://github.com/owner/review-entry/pull/12";
    await p.goto("about:blank");
    await p.goto(root + "studio/?files=1#source=" + pull);
    for (const [i, height] of [20, 24].entries()) await local.locator("input[type=file]").nth(i).setInputFiles({
      name: `local-${i}.obj`, mimeType: "text/plain", buffer: Buffer.from(mesh(height)),
    });
    await local.getByRole("button", { name: "Compare", exact: true }).click();
    await p.locator(".studio-root .studio-share-btn:enabled").waitFor();
    assert.equal(await p.getByRole("link", { name: "Open pull request" }).getAttribute("href"), pull);
    // It stays in the address too, so a reload keeps it, both on the empty picker and after comparing.
    await p.reload();
    assert.equal(await p.getByRole("link", { name: "Open pull request" }).getAttribute("href"), pull);
    await p.reload();
    await local.waitFor();
    assert.equal(await p.getByRole("link", { name: "Open pull request" }).getAttribute("href"), pull);
    await p.goto("about:blank");
    await p.goto(root + "studio/?files=1#source=" + pull);
    for (const [i, radius] of [10, 15].entries()) await local.locator("input[type=file]").nth(i).setInputFiles({
      name: `plan-${i}.dxf`, mimeType: "image/vnd.dxf", buffer: Buffer.from(plate(radius)),
    });
    await local.getByRole("button", { name: "Compare", exact: true }).click();
    await entry.getByText("Drawing review", { exact: true }).waitFor();
    assert.equal(await entry.getByRole("link", { name: "Open pull request" }).getAttribute("href"), pull);
    const localAddress = new URL(p.url());
    assert.equal(localAddress.searchParams.get("review"), "pair");
    const localParams = new URLSearchParams(localAddress.hash.slice(1));
    assert.deepEqual([...localParams.keys()].sort(), ["source", "units"]);
    assert.equal(localParams.get("source"), pull);
    assert.match(localParams.get("units"), /^mm,mm,[0-9.]+$/);
    await p.reload();
    const pairPicker = p.locator(".file-dialog");
    await pairPicker.waitFor();
    for (const [i, radius] of [10, 15].entries()) await pairPicker.locator("input[type=file]").nth(i).setInputFiles({
      name: `plan-${i}.dxf`, mimeType: "image/vnd.dxf", buffer: Buffer.from(plate(radius)),
    });
    await pairPicker.getByRole("button", { name: "Compare in this browser" }).click();
    await entry.getByText("Drawing review", { exact: true }).waitFor();
    assert.equal(await entry.getByRole("link", { name: "Open pull request" }).getAttribute("href"), pull);
    assert.equal(new URL(p.url()).hash, localAddress.hash);
    // The reader lies over Studio, whose review is there again after closing a failed pair and after Back.
    const s = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", permissions: ["clipboard-write", "clipboard-read"] });
    s.setDefaultTimeout(30000);
    s.on("pageerror", e => errors.push(e.message));
    const samples = [];
    s.on("request", r => { if (r.url().includes("/samples/")) samples.push(r.url()); });
    const files = s.getByRole("dialog", { name: "Files and versions" });
    const flagged = s.getByRole("button", { name: "Flag", exact: true });
    const obj = i => ({ name: `local-${i}.obj`, mimeType: "text/plain", buffer: Buffer.from(mesh(20 + i * 4)) });
    const dxf = (i, text = plate(10 + i * 5)) => ({ name: `plan-${i}.dxf`, mimeType: "image/vnd.dxf", buffer: Buffer.from(text) });
    const compare = async pair => {
      for (const [i, file] of pair.entries()) await files.locator("input[type=file]").nth(i).setInputFiles(file);
      await files.getByRole("button", { name: "Compare", exact: true }).click();
    };
    const intact = async () => {
      await files.getByRole("button", { name: "Close modal" }).click();
      assert.equal(await flagged.getAttribute("aria-pressed"), "true");
      assert.equal(await s.locator(".review-shell").count(), 0);
      assert.equal(new URL(s.url()).search, "?files=1");
      await s.locator(".studio-files-trigger").click();
    };
    await s.goto(root + "studio/?files=1");
    await files.locator("input[type=file]").first().setInputFiles(obj(0));
    await files.locator(".studio-comparison-settings summary").click();
    await files.getByLabel("Surface threshold (mm)").fill("0.2");
    await compare([obj(0), obj(1)]);
    await s.locator(".studio-list-row").first().click();
    await flagged.click();
    samples.length = 0;
    await s.locator(".studio-files-trigger").click();
    await compare([dxf(0), dxf(1, "not a drawing")]);
    await s.locator(".file-dialog").getByText(/Could not compare/).waitFor();
    await s.keyboard.press("Escape");
    await intact();
    await compare([dxf(0), dxf(1)]);
    const result = s.locator('.review-shell #result h2[title="plan-0.dxf → plan-1.dxf"]');
    await result.waitFor();
    await s.getByRole("button", { name: "Dark mode" }).click();
    await s.goBack();
    await intact();
    assert.equal(await s.locator(".studio-root").getAttribute("data-studio-theme"), "dark");
    await s.goForward();
    await result.waitFor();
    await s.goBack();
    await result.waitFor({ state: "detached" });
    await intact();
    assert.deepEqual(samples, [], "leaving the reader never opens a sample");
    // The arm pair, which only the reader reads, is one of Studio's samples.
    await files.getByRole("button", { name: "Robot Arm · URDF" }).click();
    await s.locator('.review-shell #result h2[title="arm-v1.urdf → arm-v2.urdf"]').waitFor();
    await s.goBack();
    await s.locator(".review-shell").waitFor({ state: "detached" });
    // A chosen 3D pair goes on, with its settings, for the view link and the linked issue.
    await s.getByRole("button", { name: "Share link", exact: true }).click();
    await s.getByRole("button", { name: "Open for view link" }).click();
    await s.locator('.review-shell #result h2[title="local-0.obj → local-1.obj"]').waitFor();
    await s.locator(".copy-view").click();
    const shared = new URLSearchParams(new URL(await s.evaluate(() => navigator.clipboard.readText())).hash.slice(1));
    assert.match(shared.get("pair"), /^[0-9a-f]{64}-[0-9a-f]{64}$/);
    assert.equal(shared.get("units"), "mm,mm,0.2");
    await s.getByRole("tab", { name: "Report", exact: true }).click();
    await s.getByLabel("Link a GitHub issue or pull request").waitFor();
    await s.goBack();
    await s.locator(".review-shell").waitFor({ state: "detached" });
    assert.equal(await flagged.getAttribute("aria-pressed"), "true");
    // Forward shows what the reader compared last, not what Studio first passed on.
    const picker = s.locator(".file-dialog"), pairResult = s.locator('.review-shell #result h2[title="local-0.obj → local-1.obj"]');
    await s.goForward();
    await pairResult.waitFor();
    await s.locator(".review-shell").getByRole("button", { name: /Compare files/ }).click();
    await picker.getByLabel("Surface threshold (mm)").fill("0.5");
    await picker.getByRole("button", { name: "Compare in this browser" }).click();
    await picker.waitFor({ state: "hidden" });
    await s.goBack();
    await s.locator(".review-shell").waitFor({ state: "detached" });
    await s.goForward();
    await pairResult.waitFor();
    assert.equal(new URLSearchParams(new URL(s.url()).hash.slice(1)).get("units"), "mm,mm,0.5");
    await s.goBack();
    await s.locator(".review-shell").waitFor({ state: "detached" });
    // What Studio is still loading stops when the reader comes back over it.
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const slow = "**/samples/voron-tap-r6-r8/report.json";
    await s.route(slow, async route => { await held; await route.continue(); });
    await s.locator(".studio-files-trigger").click();
    const asked = s.waitForRequest(slow);
    await files.getByRole("button", { name: "Voron Tap" }).click();
    await asked;
    await s.goForward();
    await pairResult.waitFor();
    const address = s.url();
    release();
    await s.waitForTimeout(2000);
    assert.equal(s.url(), address, "Studio leaves the reader's address alone");
    await s.goBack();
    await s.locator(".review-shell").waitFor({ state: "detached" });
    assert.equal(await flagged.getAttribute("aria-pressed"), "true");
    // Both arm downloads must be aborted, not just ignored, when Forward
    // brings the pair reader back. Instrument fetch signals and hold responses.
    const watchArmAborts = page => page.evaluate(() => {
      const fetchOriginal = window.fetch;
      window.armAborts = [];
      window.fetch = (input, init) => {
        const name = String(input).match(/\/examples\/(arm-v[12]\.urdf)$/)?.[1];
        if (name) init?.signal?.addEventListener("abort", () => window.armAborts.push(name), { once: true });
        return fetchOriginal(input, init);
      };
    });
    await watchArmAborts(s);
    let releaseArm;
    const armGate = new Promise(resolve => { releaseArm = resolve; });
    const armPattern = "**/examples/arm-v*.urdf";
    await s.route(armPattern, async route => {
      await armGate;
      await route.continue().catch(() => {});
    });
    try {
      await s.locator(".studio-files-trigger").click();
      const requested = Promise.all([1, 2].map(i => s.waitForRequest(`**/examples/arm-v${i}.urdf`)));
      await files.getByRole("button", { name: "Robot Arm · URDF" }).click();
      await requested;
      await s.goForward();
      await pairResult.waitFor();
      await s.waitForFunction(() => window.armAborts.length === 2);
      assert.deepEqual((await s.evaluate(() => window.armAborts)).sort(), ["arm-v1.urdf", "arm-v2.urdf"]);
      await s.goBack();
      await s.locator(".review-shell").waitFor({ state: "detached" });
      assert.equal(await flagged.getAttribute("aria-pressed"), "true");
    } finally {
      releaseArm();
      await s.unroute(armPattern);
    }
    // A failed first request must also stop its sibling, in either reader.
    const failArm = async (page, button, message) => {
      await page.evaluate(() => { window.armAborts = []; });
      let releaseSibling;
      const sibling = new Promise(resolve => { releaseSibling = resolve; });
      await page.route(armPattern, async route => {
        if (route.request().url().endsWith("arm-v1.urdf")) await route.fulfill({ status: 500 });
        else {
          await sibling;
          await route.continue().catch(() => {});
        }
      });
      try {
        const requested = page.waitForRequest("**/examples/arm-v2.urdf");
        await button.click();
        await requested;
        await message.waitFor();
        await page.waitForFunction(() => window.armAborts.includes("arm-v2.urdf"));
      } finally {
        releaseSibling();
        await page.unroute(armPattern);
      }
    };
    await s.locator(".studio-files-trigger").click();
    await failArm(s, files.getByRole("button", { name: "Robot Arm · URDF" }), s.getByText("Could not load the example. Try again.", { exact: true }));
    assert.equal(await flagged.getAttribute("aria-pressed"), "true");
    await p.goto(root + "studio/?review=pair&files=1");
    await watchArmAborts(p);
    await failArm(p, p.getByRole("button", { name: "Try a robot arm comparison" }), p.getByText("Could not load the example. Try again.", { exact: true }));
    assert.equal(await p.locator(".file-dialog .file-name").count(), 0);
    // Closing the pair picker itself must cancel both active downloads.
    await p.evaluate(() => { window.armAborts = []; });
    let releasePicker;
    const pickerGate = new Promise(resolve => { releasePicker = resolve; });
    await p.route(armPattern, async route => {
      await pickerGate;
      await route.continue().catch(() => {});
    });
    try {
      const requested = Promise.all([1, 2].map(i => p.waitForRequest(`**/examples/arm-v${i}.urdf`)));
      await p.getByRole("button", { name: "Try a robot arm comparison" }).click();
      await requested;
      await p.keyboard.press("Escape");
      await p.locator(".file-dialog").waitFor({ state: "hidden" });
      await p.waitForFunction(() => window.armAborts.length === 2);
      assert.deepEqual((await p.evaluate(() => window.armAborts)).sort(), ["arm-v1.urdf", "arm-v2.urdf"]);
    } finally {
      releasePicker();
      await p.unroute(armPattern);
    }
    await p.locator(".review-shell .studio-topbar").getByRole("button", { name: /Compare files/ }).click();
    assert.equal(await p.locator(".file-dialog .file-name").count(), 0);
    assert.deepEqual(errors, []);
    console.log("canonical structured and mixed review entry preserves every pinned pair and legacy view links");
  } finally {
    await browser.close();
  }
}
