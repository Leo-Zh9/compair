// Measures goal 6 on one machine: node goal6.mjs FOLDER SITE [table]. goal6.sh starts it, see there.
// FOLDER gets files/ (the pairs, kept) and results.jsonl (one line per measurement). It goes on where it stopped,
// for LIMIT seconds, and says what is left. SITE is the site folder of a built tree, with out/ and node_modules/.
import { createSecureServer } from "node:http2";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

const [folder, site, table] = process.argv.slice(2), began = Date.now(), limit = 1000 * (process.env.LIMIT ?? 150);
const { chromium } = createRequire(join(site, "x.js"))("playwright");
const { sourceUrl } = await import(join(site, "scripts/scorecard/judge.mjs"));
const log = join(folder, "results.jsonl"), ROUNDS = 3, MOST = 10e6, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const middle = (list) => { const s = list.filter(Number.isFinite).sort((a, b) => a - b), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : NaN; };

// ---- the pairs
mkdirSync(join(folder, "files"), { recursive: true });
const all = JSON.parse(readFileSync(join(site, "scripts/scorecard/pairs.json"), "utf8")), sizes = join(folder, "sizes.json");
const known = existsSync(sizes) ? JSON.parse(readFileSync(sizes, "utf8")) : {};
const fileOf = (pair, side) => join(folder, "files", pair.id + "-" + side + "." + pair[side][1].split(".").at(-1).toLowerCase());
const late = () => Date.now() - began > limit;
for (const pair of all) {
  if (known[pair.id] !== undefined || table) continue;
  if (late()) { console.log("Still loading files. Start it again."); process.exit(3); }
  const got = {};
  for (const side of ["old", "new"]) {
    const r = await fetch(sourceUrl(pair, side), { signal: AbortSignal.timeout(90_000) });
    if (!r.ok) throw new Error(`${pair.id}: status ${r.status} for ${sourceUrl(pair, side)}`);
    // Not all of a large file is needed to know that it is too large.
    if (+r.headers.get("content-length") > MOST && !r.headers.get("content-encoding")) { await r.body.cancel(); got[side] = Buffer.alloc(MOST + 1); break; }
    got[side] = Buffer.from(await r.arrayBuffer());
  }
  const size = Object.values(got).reduce((sum, b) => sum + b.length, 0);
  if (size <= MOST) for (const side of ["old", "new"]) writeFileSync(fileOf(pair, side), got[side]);
  known[pair.id] = size;
  writeFileSync(sizes, JSON.stringify(known));
}
const pairs = all.filter((pair) => known[pair.id] <= MOST);

// ---- what to measure, in rounds, so that a slow minute does not hit one pair three times
// The software graphics is in all of them. "bare" leaves out the drawing, to see what it adds.
const PAGES = { home: "", example: "compare/?sample=jubilee-groovemount" };
const LINES = {
  normal: { down: 10e6 / 8, up: 5e6 / 8, wait: 40, words: "10 Mbit/s, 40 ms per request, 1280 x 844" },
  phone: { down: 1.6e6 * 0.9 / 8, up: 0.75e6 * 0.9 / 8, wait: 562.5, phone: true, words: "slow 4G as in Chrome: 1.44 Mbit/s, 562 ms per request, 390 x 844" },
  slowphone: { down: 1.6e6 * 0.9 / 8, up: 0.75e6 * 0.9 / 8, wait: 562.5, phone: true, cpu: 4, words: "the same, and a processor that is 4 times slower" },
};
const jobs = [];
for (let round = 1; round <= ROUNDS; round++) {
  for (const page of Object.keys(PAGES)) for (const line of Object.keys(LINES)) for (const bare of [false, true]) if (!bare || line !== "slowphone") jobs.push({ round, page, line, bare });
  for (const pair of round % 2 ? pairs : [...pairs].reverse()) jobs.push({ round, pair: pair.id, bare: false });
  for (const pair of pairs) if (known[pair.id] > 4.5e6) jobs.push({ round, pair: pair.id, bare: true });
}
const key = ({ round, page, line, pair, bare }) => [round, page ?? pair, line ?? "", bare ? "bare" : ""].join(" ");
const results = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
if (table) { show(); process.exit(0); }
const done = new Set(results.map(key));

// ---- the site, compressed as the live one does it (Brotli 3, pictures as they are), over HTTP/2
const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".png": "image/png", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain" };
const ready = new Map();
function answer(path) {
  if (ready.has(path)) return ready.get(path);
  let file = join(site, "out", decodeURIComponent(path)), made = null;
  if (path.endsWith("/")) file = join(file, "index.html");
  if (file.startsWith(join(site, "out")) && existsSync(file) && statSync(file).isFile()) {
    const body = readFileSync(file), type = types[extname(file)] ?? "application/octet-stream", as = /webp|png|woff2/.test(type);
    made = { body: as ? body : brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 3 } }), head: { ":status": 200, "content-type": type,
      "cache-control": path.startsWith("/vendor/") ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate", ...(!as && { "content-encoding": "br" }) } };
  }
  ready.set(path, made);
  return made;
}
const server = createSecureServer({ key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")), allowHTTP1: true }, (q, r) => {
  const found = answer(q.url.split("?")[0]);
  if (!found) { r.writeHead(404); return r.end(); }
  const { ":status": status, ...head } = found.head;
  r.writeHead(status, head);
  r.end(found.body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const root = `https://127.0.0.1:${server.address().port}/`;

// ---- the machine: how busy it is without us, and a fixed calculation that shows if it is slower than before
const cpu = () => { const n = readFileSync("/proc/stat", "utf8").split("\n")[0].trim().split(/\s+/).slice(1).map(Number); return { idle: n[3] + n[4], all: n.reduce((a, b) => a + b, 0) }; };
async function busy(ms = 700) {
  const a = cpu();
  await sleep(ms);
  const b = cpu();
  return 1 - (b.idle - a.idle) / (b.all - a.all);
}
function probe() {
  const start = performance.now(), n = new Float64Array(1 << 16);
  let x = 1;
  for (let i = 0; i < 4e6; i++) { x = (x * 48271) % 2147483647; n[x & 65535] += x * 0.5; }
  return performance.now() - start + (n[0] === -1 ? 1 : 0);
}

function inPage(bare) {
  Object.defineProperty(navigator, "deviceMemory", { value: 8 }); // what the Mac itself says, the virtual machine has less
  window.seen = { tasks: [], worker: null };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) seen.tasks.push([e.startTime, e.duration]); }).observe({ type: "longtask", buffered: true });
  new PerformanceObserver((l) => { for (const e of l.getEntries()) {seen.largest = e.startTime;} }).observe({ type: "largest-contentful-paint", buffered: true });
  const W = window.Worker;
  window.Worker = class extends W {
    constructor(...a) { super(...a); this.addEventListener("message", ({ data }) => { if (data.result) seen.worker = data.result.timing; }); }
  };
  for (const type of [WebGLRenderingContext, WebGL2RenderingContext]) for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
    const draw = type.prototype[name];
    if (!draw) continue;
    type.prototype[name] = function (...a) {
      const count = name.startsWith("drawArrays") ? a[2] : a[1];
      if (count > 300 && !seen.draw) {
        seen.draw = performance.now();
        if (this.fenceSync) requestAnimationFrame(() => { // asks when the picture is ready, and does not wait for it
          const fence = this.fenceSync(this.SYNC_GPU_COMMANDS_COMPLETE, 0);
          this.flush();
          const timer = setInterval(() => { if (this.getSyncParameter(fence, this.SYNC_STATUS) === this.SIGNALED) { seen.drawn = performance.now(); clearInterval(timer); } }, 10);
        });
      }
      if (!bare) return draw.apply(this, a);
    };
  }
}
const launch = () => chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"] });
const round1 = (v) => (Number.isFinite(v) ? Math.round(v) : undefined);

async function measurePair(browser, job) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 }, reducedMotion: "reduce", ignoreHTTPSErrors: true }), page = await context.newPage();
  await page.addInitScript(inPage, job.bare);
  await page.goto(root + "compare/?files=1");
  await page.locator(".file-dialog").waitFor();
  const pair = pairs.find(({ id }) => id === job.pair);
  for (const [i, side] of ["old", "new"].entries()) await page.locator("input[type=file]").nth(i).setInputFiles(fileOf(pair, side));
  const go = page.getByRole("button", { name: "Compare in this browser", exact: true });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll(".file-dialog button")].find((e) => e.textContent.trim() === "Compare in this browser");
    if (!b || b.disabled) return false;
    b.addEventListener("click", () => {
      seen.click = performance.now();
      const look = () => {
        const list = document.querySelector("#panel-changes"), dialog = document.querySelector(".file-dialog"), said = document.querySelector(".file-status")?.textContent.trim();
        if (!dialog?.open && list?.innerText.trim()) seen.list = performance.now();
        else if (dialog?.open && !/Comparing/.test(dialog.innerText) && said) Object.assign(seen, { list: performance.now(), refused: said });
        else setTimeout(look, 10);
      };
      setTimeout(look, 10);
    }, { capture: true, once: true });
    return true;
  });
  await go.click();
  await page.waitForFunction(() => seen.list, null, { timeout: 120_000, polling: 50 });
  await page.waitForFunction(() => seen.drawn || seen.refused, null, { timeout: 6000, polling: 50 }).catch(() => {}); // a list can come without a model
  const seen = await page.evaluate(() => window.seen);
  return { list: round1(seen.list - seen.click), picture: round1(seen.drawn - seen.click), read: round1(seen.worker?.readMs), compared: round1(seen.worker?.diffMs), refused: seen.refused };
}

async function measurePage(browser, job) {
  const line = LINES[job.line];
  const context = await browser.newContext({ ignoreHTTPSErrors: true, ...(line.phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 844 } }) });
  const page = await context.newPage(), net = await context.newCDPSession(page);
  await net.send("Network.enable");
  await net.send("Network.emulateNetworkConditions", { offline: false, latency: line.wait, downloadThroughput: line.down, uploadThroughput: line.up });
  if (line.cpu) await net.send("Emulation.setCPUThrottlingRate", { rate: line.cpu });
  let bytes = 0, early, last = Date.now();
  const urls = new Map(), largest = [];
  net.on("Network.requestWillBeSent", ({ requestId, request }) => { urls.set(requestId, request.url.replace(root, "/")); last = Date.now(); });
  net.on("Network.loadingFinished", ({ requestId, encodedDataLength }) => { bytes += encodedDataLength; largest.push([Math.round(encodedDataLength / 1000), urls.get(requestId)]); last = Date.now(); });
  await page.addInitScript(inPage, job.bare);
  await page.addInitScript((home) => {
    // Usable: the text is there and the controls react, so React has taken them over. On the example: a change can be chosen.
    const look = () => {
      const control = document.querySelector(home ? ".revision-toggle button" : ".change");
      if (control && Object.keys(control).some((k) => k.startsWith("__reactProps"))) seen.usable = performance.now();
      else setTimeout(look, 10);
    };
    look();
    // The picture of the home page: loaded, and in the next frame.
    const shown = () => {
      const image = document.querySelector(".drawing img:nth-of-type(2)");
      if (image?.complete && image.naturalWidth) requestAnimationFrame(() => { seen.image = performance.now(); });
      else setTimeout(shown, 10);
    };
    if (home) shown();
  }, job.page === "home");
  await page.goto(root + PAGES[job.page], { waitUntil: "commit" });
  await page.waitForFunction(() => window.seen?.usable, null, { timeout: 90_000, polling: 50 });
  early = bytes;
  // The proof: a real click, and how long until the page answers it.
  // Measured in the page, because Playwright waits for a quiet page before it clicks.
  const control = page.locator(job.page === "home" ? ".revision-toggle button" : ".change").first(), s = Date.now();
  await control.evaluate((e) => {
    e.scrollIntoView({ block: "center", behavior: "instant" });
    const before = e.getAttribute("aria-pressed");
    e.addEventListener("mousedown", ({ timeStamp }) => { seen.down = timeStamp; }, { once: true, capture: true });
    const watch = new MutationObserver(() => { if (seen.down && !seen.answered && e.getAttribute("aria-pressed") !== before) seen.answered = performance.now(); });
    watch.observe(e, { attributes: true });
  });
  const box = await control.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForFunction(() => seen.answered, null, { timeout: 10_000, polling: 50 }).catch(() => {});
  while (Date.now() - last < 2500 && Date.now() - s < 60_000) await sleep(100);
  await page.waitForFunction((home) => (home ? document.querySelector(".drawing[data-ready]") : seen.drawn), job.page === "home", { timeout: 5000, polling: 50 }).catch(() => {});
  const seen = await page.evaluate(() => ({ ...window.seen, text: performance.getEntriesByName("first-contentful-paint")[0]?.startTime }));
  return { text: round1(seen.text), image: round1(seen.image), biggest: round1(seen.largest), usable: round1(Math.max(seen.usable, seen.text)), drawn: round1(seen.drawn), reacts: round1(seen.answered - seen.down), early: Math.round(early / 1000), kb: Math.round(bytes / 1000),
    blocked: round1(seen.tasks.reduce((sum, [, ms]) => sum + Math.max(0, ms - 50), 0)), largest: largest.sort((a, b) => b[0] - a[0]).slice(0, 5) };
}

// ---- go on where it stopped
for (const page of Object.values(PAGES)) answer("/" + page.split("?")[0]);
let left = jobs.filter((job) => !done.has(key(job))), waited = 0;
const out = join(site, "out");
{ // compress everything before the first measurement
  const { readdirSync } = await import("node:fs");
  for (const f of readdirSync(out, { recursive: true })) if (statSync(join(out, f)).isFile() && statSync(join(out, f)).size < 2e7) answer("/" + f);
}
probe(); probe();
while (left.length && !late()) {
  const before = await busy();
  if (before > 0.1) { // somebody else works on it: wait, and do not measure
    waited++;
    await sleep(1500);
    continue;
  }
  const job = left.shift(), speed = Math.round(probe());
  let browser = await launch(), found;
  try {
    found = await Promise.race([(job.page ? measurePage : measurePair)(browser, job), sleep(130_000).then(() => { throw new Error("No answer within 130 s."); })]);
  } catch (error) {
    found = { fault: error.message.split("\n")[0] };
  }
  await Promise.race([browser.close(), sleep(5000)]);
  appendFileSync(log, JSON.stringify({ ...job, ...found, busy: +before.toFixed(3), probe: speed, at: new Date().toISOString() }) + "\n");
  if (found.fault) console.log(key(job), found.fault);
}
console.log(left.length ? `${left.length} of ${jobs.length} measurements left. Start it again.` : "DONE", waited ? `Waited ${waited} times for other work.` : "");
server.close();
process.exit(left.length ? 3 : 0);

// ---- the numbers
function show() {
  const s = (ms) => (Number.isFinite(ms) ? (ms / 1000).toFixed(2) + " s" : "-"), of = (rows, name) => middle(rows.map((r) => r[name]));
  const busyness = results.map((r) => r.busy).sort((a, b) => a - b), probes = results.map((r) => r.probe).sort((a, b) => a - b);
  console.log(`${results.length} of ${jobs.length} measurements, ${results.filter((r) => r.fault).length} faults. Processor in use by others just before each: middle ${(100 * middle(busyness)).toFixed(0)} %, most ${(100 * busyness.at(-1)).toFixed(0)} %.`);
  console.log(`A fixed calculation took ${probes[0]} to ${probes.at(-1)} ms, middle ${middle(probes)}: the machine itself was up to ${(probes.at(-1) / middle(probes)).toFixed(2)} times slower than usual.\n`);
  const lines = pairs.map((pair) => {
    const rows = results.filter((r) => r.pair === pair.id && !r.bare && !r.fault), bare = results.filter((r) => r.pair === pair.id && r.bare && !r.fault);
    return { id: pair.id, type: pair.new[1].split(".").at(-1).toLowerCase(), mb: known[pair.id] / 1e6, n: rows.length, list: of(rows, "list"), worst: Math.max(...rows.map((r) => r.list)), all: rows.map((r) => r.list), read: of(rows, "read"), compared: of(rows, "compared"),
      picture: of(rows, "picture"), bare: of(bare, "list"), refused: rows.find((r) => r.refused)?.refused };
  }).filter((l) => l.n).sort((a, b) => b.list - a.list);
  if (lines.length) {
    console.log(`PAIRS up to 10 MB: ${lines.length}. Click to list, middle of ${Math.min(...lines.map((l) => l.n))} to ${Math.max(...lines.map((l) => l.n))} runs: middle pair ${s(middle(lines.map((l) => l.list)))}, slowest ${lines[0].id} ${s(lines[0].list)}. Over 5 s: ${lines.filter((l) => l.list > 5000).length}. Slowest single measurement ${s(Math.max(...lines.map((l) => l.worst)))}.`);
    console.log("| pair | file | MB | list | the single runs | reading | comparing | first picture | list without drawing |\n|---|---|---|---|---|---|---|---|---|");
    for (const l of lines) console.log(`| ${l.id} | ${l.type} | ${l.mb.toFixed(1)} | ${s(l.list)} | ${l.all.map((v) => (v / 1000).toFixed(2)).join(" ")} | ${s(l.read)} | ${s(l.compared)} | ${s(l.picture)} | ${s(l.bare)} | ${l.refused ?? ""}`);
  }
  for (const page of Object.keys(PAGES)) {
    console.log(`\n${page.toUpperCase()} (/${PAGES[page]}), nothing in the cache`);
    console.log("| line | text | image | usable | a click is answered in | 3D drawn | kB until usable | kB in all | main thread blocked |\n|---|---|---|---|---|---|---|---|---|");
    for (const line of Object.keys(LINES)) for (const bare of [false, true]) {
      const rows = results.filter((r) => r.page === page && r.line === line && r.bare === bare && !r.fault);
      if (rows.length) console.log(`| ${line}${bare ? ", without drawing" : ""} | ${s(of(rows, "text"))} | ${s(of(rows, "image"))} | ${s(of(rows, "usable"))} | ${s(of(rows, "reacts"))} | ${s(of(rows, "drawn"))} | ${of(rows, "early")} | ${of(rows, "kb")} | ${s(of(rows, "blocked"))} |`);
    }
    const one = results.find((r) => r.page === page && r.largest);
    if (one) console.log("Largest: " + one.largest.map(([kb, url]) => `${url} ${kb} kB`).join(", "));
  }
  for (const [name, line] of Object.entries(LINES)) console.log(`${name}: ${line.words}`);
}
