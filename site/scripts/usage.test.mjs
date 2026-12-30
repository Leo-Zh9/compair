import test from "node:test";
import assert from "node:assert/strict";

const site = "https://compair-cad.vercel.app";
const names = ["window", "location", "navigator", "sessionStorage", "fetch", "Date"];
const before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
let fresh = 0;

function storage(saved) {
  const map = new Map(saved === undefined ? [] : [["compair:used", saved]]);
  return { map, getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value) };
}

// A page of its own: what it sent, and a way to act on it.
async function open({ href = site + "/studio/", acted = true, webdriver = false, tab = storage(),
  day = "2026-01-02", fetch = async () => ({ ok: true }) } = {}) {
  const sent = [], listeners = new Map(), RealDate = before.at(-1)[1].value;
  const page = {
    sent, tab, day, listeners,
    kinds: () => sent.map(([, options]) => options.body),
    act(name = "pointerdown", isTrusted = true, on = ".studio-viewport-area") {
      listeners.get(name)?.({ isTrusted, target: { closest: (places) => places.split(", ").includes(on) || null } });
    },
  };
  const values = {
    window: {
      addEventListener(name, listener, options) {
        assert.deepEqual(options, { capture: true, passive: true });
        listeners.set(name, listener);
      },
    },
    location: new URL(href),
    navigator: { webdriver, userActivation: { hasBeenActive: true } },
    sessionStorage: tab,
    fetch: (...request) => (sent.push(request), fetch()),
    Date: class extends RealDate { constructor() { super(page.day + "T23:59:59Z"); } },
  };
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  Object.assign(page, await import("../src/lib/usage.ts?" + fresh++));
  if (acted) page.act();
  return page;
}

test.afterEach(() => {
  for (const [name, was] of before) {
    if (was) Object.defineProperty(globalThis, name, was);
    else delete globalThis[name];
  }
});

test("only the kind is sent", async () => {
  const page = await open({ href: site + "/studio/?preview=1#repo=acme/secret-robot" });
  page.used("pull-request", "acme/secret-robot secret.step");
  assert.deepEqual(page.sent, [[site + "/api/used/",
    { method: "POST", body: "pull-request", mode: "no-cors", keepalive: true, credentials: "omit", priority: "low" }]]);
});

test("nothing is counted at another address or for a script", async () => {
  for (const href of ["http://localhost:3000/", "http://127.0.0.1:3000/", "https://leo-zh8.github.io/compair/",
    "https://compair-git-main-leo.vercel.app/", "http://compair-cad.vercel.app/", "https://compair-cad.vercel.app.evil.com/",
    "https://compair-cad.vercel.app:8443/"]) {
    const page = await open({ href });
    page.used("sample", "a");
    assert.deepEqual(page.sent, [], href);
  }
  const copy = await open({ href: "https://leo-zh9.github.io/compair/studio/" });
  copy.used("own-files", "a");
  assert.equal(copy.sent[0][0], site + "/api/used/", "the copy on GitHub Pages counts at the site");
  const page = await open({ webdriver: true, acted: false });
  page.used("sample", "a");
  page.act();
  assert.deepEqual([page.sent, page.tab.map.size], [[], 0]);
});

test("a comparison waits for the first action, and only the latest one waits", async () => {
  for (const action of ["pointerdown", "keydown", "wheel"]) {
    const page = await open({ acted: false });
    page.used("sample", "a");
    page.used("own-files", "b");
    page.act(action, false);
    assert.deepEqual([page.sent, page.tab.map.size], [[], 0], "an event from a script is no action");
    page.act(action);
    assert.deepEqual(page.kinds(), ["own-files"]);
    page.used("sample", "a");
    page.act(action);
    assert.deepEqual(page.kinds(), ["own-files", "sample"]);
  }
});

test("after an action nothing waits", async () => {
  const page = await open({ acted: false });
  page.used("pull-request", "a");
  page.act();
  page.used("own-files", "b");
  assert.deepEqual(page.kinds(), ["pull-request", "own-files"]);
});

test("a sample counts when someone works with the model or its changes", async () => {
  for (const place of [".studio-viewport-area", ".studio-panel"]) {
    const page = await open();
    page.used("sample", "a");
    page.act("pointerdown", true, "header");
    page.act("keydown", true, "body");
    assert.deepEqual(page.sent, []);
    page.act("wheel", true, place);
    page.act("wheel", true, place);
    assert.deepEqual(page.kinds(), ["sample"]);
  }
});

test("a comparison that waited over a reload counts at the first action", async () => {
  const page = await open({ acted: false });
  page.used("pull-request", "a");
  const again = await open({ acted: false, tab: page.tab });
  again.used("pull-request", "a");
  assert.deepEqual(again.sent, []);
  again.act();
  assert.deepEqual([page.sent, again.kinds()], [[], ["pull-request"]]);
});

test("the same comparison counts once in a tab and a day", async () => {
  const first = await open();
  for (const [kind, thing] of [["sample", "a"], ["sample", "a"], ["own-files", "a"], ["sample", "b"], ["sample", "a"]]) first.used(kind, thing), first.act();
  assert.deepEqual(first.kinds(), ["sample", "own-files", "sample"]);
  assert.deepEqual(JSON.parse(first.tab.map.get("compair:used")), ["2026-01-02", "sample a", "own-files a", "sample b"]);

  const next = await open({ tab: first.tab });
  next.used("sample", "a"), next.act();
  assert.deepEqual(next.sent, []);
  next.day = "2026-01-03";
  next.used("sample", "a"), next.act();
  next.used("sample", "a"), next.act();
  assert.deepEqual(next.kinds(), ["sample"]);
  assert.deepEqual(JSON.parse(next.tab.map.get("compair:used")), ["2026-01-03", "sample a"]);

  const other = await open();
  other.used("sample", "a"), other.act();
  assert.deepEqual(other.kinds(), ["sample"], "another tab counts again");
});

test("without storage the page itself remembers", async () => {
  const fail = () => { throw new Error("blocked"); };
  const full = { ...storage('["2026-01-02","sample b"]'), setItem: fail };
  for (const tab of [{ getItem: fail, setItem: fail }, full, storage("{"), storage("null"), storage("7"), storage('{"0":"2026-01-02"}')]) {
    const page = await open({ tab });
    for (let i = 0; i < 2; i++) page.used("sample", "a"), page.act();
    assert.deepEqual(page.kinds(), ["sample"]);
  }
  const page = await open();
  Object.defineProperty(globalThis, "sessionStorage", { get: fail, configurable: true });
  for (let i = 0; i < 2; i++) page.used("sample", "a"), page.act();
  assert.deepEqual(page.kinds(), ["sample"]);
});

test("a request that fails changes nothing", async () => {
  for (const fetch of [() => Promise.reject(new Error("offline")), () => { throw new Error("blocked"); }, () => new Promise(() => {})]) {
    const page = await open({ fetch });
    assert.equal(page.used("own-files", "a"), undefined);
    page.used("own-files", "a");
    await new Promise(setImmediate); // node fails the test for a rejection that nobody handles
    assert.equal(page.sent.length, 1);
  }
});
