import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { onlyPage, pages, seen } from "../src/lib/analytics.ts";
import { OLD_SITE_URLS } from "../src/lib/site.ts";
import { STUDIO_SAMPLES } from "../src/components/studio/studioSamples.ts";

const read = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
const site = "https://compair-cad.vercel.app";
const send = (url) => onlyPage({ type: "pageview", url })?.url;

// Every name that the site puts in an address, before or after the #.
const hash = (letter, length = 40) => letter.repeat(length);
const secrets = new URLSearchParams([
  "sample=secret&view=wipe&change=7&files=1&preview=1&setup=1&review=pair&repo=acme/secret-robot&pr=4821&run=9911",
  `base=${hash("a")}&head=${hash("b")}&old=arms/secret-old.step&new=arms/secret-new.step&unit=mm&t=0.15&index=0&total=12`,
  `source=https://github.com/acme/secret-robot/pull/4821&rev=${hash("a", 12)}-${hash("b", 12)}`,
  `pair=${hash("c", 64)}-${hash("d", 64)}&units=mm,mm,0.15&tab=parts&pos=40&part=3&only=1,2&hide=3,4&held=5,6&unlinked=1&solid=1`,
  "baseCam=1,2,3&headCam=1,2,3&wipeCam=1,2,3&overlayCam=1,2,3",
  "layout=split&mode=overlay&fade=40&sync=1&v=1&sel=7&isolate=1&names=secret",
].join("&"));

test("the list of address parameters is complete", () => {
  const code = [
    "app/page.tsx", "components/app/CompareApp.tsx", "components/studio/StudioApp.tsx",
    "components/studio/ReviewEntry.tsx", "lib/githubPreview.ts", "lib/reviewEntry.ts",
  ].map(read).join("\n");
  const used = [...code.matchAll(/\b(?:get|getAll|has|set|append)\("(\w+)"/g)].map((m) => m[1]);
  assert.ok(used.includes("repo") && used.includes("source") && used.includes("pair") && used.includes("review"));
  for (const name of used) assert.ok(secrets.has(name), name);
});

test("no address parameter is sent", () => {
  const parts = ["?" + secrets, "#" + secrets, "?preview=1#" + secrets, "?" + secrets + "#" + secrets];
  for (const [name, value] of secrets) parts.push(`?${name}=${value}`, `#${name}=${value}`);
  for (const page of pages) for (const part of parts) assert.equal(send(site + page + part), site + page);
});

test("an address that is not a page of the site is not sent", () => {
  for (const url of [
    "/acme/secret-robot", "/compare/secret.step", "/compare/own-files/secret.step", "/compare/sample/secret",
    "/compare/%2e%2e/secret", "/compare/;secret", "/compare//secret", "/COMPARE/", "/%23repo=acme",
    "/compare/%3Frepo=acme", "/compare/", "/compare/error/too-large", "/docs/private.step", "/docs/secret", "/_next/static/x.js",
    "/studio", "/studio/", "/studio/secret.step", "/studio/own-files/secret.step", "/studio/sample/secret",
  ]) assert.equal(send(site + url), undefined, url);
  for (const url of ["", "secret", "/compare/", "javascript:secret", "data:text/plain,secret", "file:///home/leo/secret.step", "https://"])
    assert.equal(send(url), undefined, url);
  assert.equal(send("https://leo:secret@example.com:81/setup?a#b"), site + "/setup");
});

test("only the type and the address of a page view are kept", () => {
  const event = { type: "pageview", url: site + "/", payload: { name: "secret.step" } };
  assert.deepEqual(onlyPage(event), { type: "pageview", url: site + "/" });
  assert.equal(onlyPage({ ...event, type: "event" }), null);
});

test("every sample has a page", () => {
  const names = JSON.parse(read("sample-index.json")).map((s) => s.name);
  const under = (prefix) => pages.filter((page) => page.startsWith(prefix)).sort();
  assert.deepEqual(under("/compare/sample/"), [...names, "robot-arm"].map((name) => "/compare/sample/" + name).sort());
  // The workbench lists samples of its own and the robot arm, and its reader opens all of the others.
  const studio = new Set([...names, ...STUDIO_SAMPLES.map((s) => s.id), "robot-arm"]);
  assert.deepEqual(under("/studio/sample/"), [...studio].map((name) => "/studio/sample/" + name).sort());
});

test("a page view leaves only from the real site, once for each state", () => {
  const scripts = [];
  globalThis.window = globalThis;
  globalThis.document = {
    referrer: "https://github.com/acme/secret-robot/pull/4821",
    head: { querySelector: () => null, appendChild: (script) => scripts.push(script) },
    createElement: () => ({ dataset: {} }),
  };
  try {
    for (const href of ["http://localhost:3000/", "http://127.0.0.1:3000/", "https://leo-zh9.github.io/compair/",
      "https://compair-git-main-leo.vercel.app/", "http://compair-cad.vercel.app/", "https://compair-cad.vercel.app.evil.com/", "https://datum-diff.vercel.app.evil.com/"]) {
      globalThis.location = new URL(href);
      seen("/");
    }
    assert.equal(scripts.length, 0);
    assert.equal(window.vaq, undefined);
    globalThis.location = new URL(site + "/compare/?preview=1#repo=acme/secret-robot");
    const { head, createElement } = document;
    for (const referrer of [document.referrer, "not an address"]) {
      globalThis.document = Object.freeze({ referrer, head, createElement });
      seen("/");
    }
    assert.equal(scripts.length, 0, "the script loads although it can read the referring address");
    assert.equal(window.vaq, undefined);
    globalThis.document = { referrer: "https://github.com/acme/secret-robot/pull/4821", head, createElement };
    for (const page of ["/", "/", "/setup", "/setup", "/docs", "/docs", "/"]) seen(page);
    // Links that people already have open the same site at an earlier address.
    globalThis.location = new URL(OLD_SITE_URLS[0]);
    seen("/compare/files");
    for (const earlier of OLD_SITE_URLS) {
      globalThis.location = new URL(earlier);
      assert.equal(send(earlier + "compare/files"), site + "/compare/files");
    }
    assert.deepEqual(scripts.map((script) => script.src), ["/_vercel/insights/script.js"]);
    assert.equal(scripts[0].dataset.disableAutoTrack, "1");
    assert.equal(document.referrer, "https://github.com/");
    const [first, ...views] = window.vaq;
    assert.deepEqual(first, ["beforeSend", onlyPage]);
    assert.deepEqual(views, ["/", "/setup", "/docs", "/", "/compare/files"].map((page) => ["pageview", { route: page, path: page }]));
  } finally {
    for (const name of ["window", "document", "location", "va", "vaq", "vam"]) delete globalThis[name];
  }
});

test("only the site or the app is left of the referring address", async () => {
  globalThis.window = globalThis;
  globalThis.location = new URL(site + "/");
  try {
    for (const [i, [referrer, left]] of [
      ["", ""],
      ["https://github.com/acme/secret-robot/pull/4821?w=1#diff", "https://github.com/"],
      ["https://leo:secret@example.com:8443/secret", "https://example.com:8443/"],
      ["android-app://com.google.android.gm/https/secret", "android-app://com.google.android.gm/"],
      ["about:secret", ""],
      ["secret", null],
    ].entries()) {
      const scripts = [];
      globalThis.document = {
        referrer,
        head: { querySelector: () => null, appendChild: (script) => scripts.push(script) },
        createElement: () => ({ dataset: {} }),
      };
      const fresh = await import("../src/lib/analytics.ts?" + i);
      fresh.seen("/");
      assert.equal(scripts.length, left === null ? 0 : 1, referrer);
      if (left !== null) assert.equal(document.referrer, left);
    }
  } finally {
    for (const name of ["window", "document", "location", "va", "vaq", "vam"]) delete globalThis[name];
  }
});
