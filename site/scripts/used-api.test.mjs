import test from "node:test";
import assert from "node:assert/strict";
import { count, POST, redis } from "../api/used.ts";
import { SITE_URL } from "../src/lib/site.ts";

const site = SITE_URL.slice(0, -1);
const noon = Date.UTC(2026, 9, 5, 12);
const MINUTE = 60_000;
const chrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
let visitors = 0;

// A header set to null is left out. Every request has an address of its own, unless it is given.
function request(body = "own-files", changed = {}) {
  const headers = {
    origin: site,
    "user-agent": chrome,
    "x-real-ip": `2001:db8::${(++visitors).toString(16)}`,
    "content-length": String(Buffer.byteLength(body)),
    ...changed,
  };
  const kept = Object.entries(headers).filter(([, value]) => value !== null);
  return new Request(SITE_URL + "api/used/", { method: "POST", headers: kept, body });
}

async function written(sent, now = noon) {
  const rows = [];
  await count(sent, { add: async (kind, day) => void rows.push(`${day} ${kind}`) }, now);
  return rows;
}

// Runs with other globals and variables, and returns what was logged and requested.
async function world({ env = {}, answer = () => new Response('{"result":1}') }, run) {
  const logged = [], calls = [];
  const before = { fetch: globalThis.fetch, env: process.env };
  const methods = ["log", "info", "warn", "error", "debug"];
  const console_ = Object.fromEntries(methods.map((name) => [name, console[name]]));
  globalThis.fetch = async (...call) => { calls.push(call); return answer(); };
  process.env = { ...env };
  for (const name of methods) console[name] = (...line) => logged.push(line);
  try {
    return { result: await run(), logged, calls };
  } finally {
    globalThis.fetch = before.fetch;
    process.env = before.env;
    Object.assign(console, console_);
  }
}

const production = { VERCEL_ENV: "production", KV_REST_API_URL: "https://store.example", KV_REST_API_TOKEN: "secret-token" };

function empty(response) {
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.body, null);
}

test("each kind is written with its day", async () => {
  for (const kind of ["own-files", "pull-request"])
    assert.deepEqual(await written(request(kind)), [`2026-10-05 ${kind}`]);
});

test("the Action and the command line count without a browser, and only they do", async () => {
  const tool = { origin: null, "user-agent": null };
  for (const kind of ["action", "command-line"]) {
    assert.deepEqual(await written(request(kind, tool)), [`2026-10-05 ${kind}`]);
    assert.deepEqual(await written(request(kind, { ...tool, "user-agent": "curl/8.7.1" })), [`2026-10-05 ${kind}`]);
    for (const origin of [site, "https://example.com", "null"])
      assert.deepEqual(await written(request(kind, { origin })), [], "a web page is no tool");
  }
  let rows = 0;
  for (let i = 0; i < 70; i++) rows += (await written(request("action", { ...tool, "x-real-ip": "192.0.2.9" }), noon + 9 * MINUTE)).length;
  assert.equal(rows, 60);
});

test("the day changes at midnight UTC", async () => {
  const midnight = Date.UTC(2027, 0, 1);
  assert.deepEqual(await written(request(), midnight - 1), ["2026-12-31 own-files"]);
  assert.deepEqual(await written(request(), midnight), ["2027-01-01 own-files"]);
});

test("only the exact name of a kind counts", async () => {
  for (const body of ["", "x", "sample", "Own-files", "own-files ", "own-files\n", '"own-files"', "own-file", "pull-requests", "constructor"])
    assert.deepEqual(await written(request(body)), [], JSON.stringify(body));
});

test("a large body is not read, and a missing length is no reason to lose a count", async () => {
  assert.deepEqual(await written(request("own-files", { "content-length": null })), ["2026-10-05 own-files"]);
  for (const length of ["13", "1000000", "Infinity"]) {
    const sent = request("own-files", { "content-length": length });
    assert.deepEqual(await written(sent), [], String(length));
    assert.equal(sent.bodyUsed, false, String(length));
  }
});

test("only the site itself counts, at its present address and the one before", async () => {
  for (const origin of [site, "https://compair-cad.vercel.app"]) assert.equal((await written(request("own-files", { origin }))).length, 1);
  for (const origin of [null, "null", "", SITE_URL, site.replace("https", "http"), "https://compair-git-main-leo.vercel.app",
    "https://leo-zh9.github.io", site + ".evil.com", site + ":8443", "http://localhost:3000"])
    assert.deepEqual(await written(request("own-files", { origin })), [], String(origin));
});

test("a request without an address does not count", async () => {
  for (const address of [null, ""]) assert.deepEqual(await written(request("own-files", { "x-real-ip": address })), []);
});

test("browsers count", async () => {
  for (const agent of [
    chrome,
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0",
    chrome + " Edg/141.0.0.0",
    chrome + " OPR/125.0.0.0",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Android 15; Mobile; rv:144.0) Gecko/144.0 Firefox/144.0",
    "Mozilla/5.0 (Linux; Android 11; CUBOT NOTE 20) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Linux; Android 9; CUBOT_X19 Build/PPR1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Linux; Android 12; Cubot) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
  ]) assert.equal((await written(request("own-files", { "user-agent": agent }))).length, 1, agent);
});

test("bots, link previews and scripts do not count", async () => {
  for (const agent of [
    null, "", " ",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1)",
    "Mozilla/5.0 (compatible; bingbot/2.0)", "Mozilla/5.0 (compatible; GPTBot/1.2)", "AdsBot-Google",
    "Mozilla/5.0 (compatible; Baiduspider/2.0)", "Mozilla/5.0 (compatible; ExampleCrawler/1.0)",
    chrome.replace("Chrome", "HeadlessChrome"), chrome + " Chrome-Lighthouse", chrome + " BingPreview/1.0b",
    "Slackbot-LinkExpanding 1.0", "Twitterbot/1.0", "TelegramBot (like TwitterBot)", "facebookexternalhit/1.1", "WhatsApp/2.23.20.0",
    "curl/8.7.1", "Wget/1.21", "python-requests/2.32", "Python-urllib/3.12", "node", "node-fetch/1.0", "undici",
    "axios/1.7.2", "Go-http-client/2.0", "Playwright/1.50", "puppeteer", "selenium/4.0",
  ]) assert.deepEqual(await written(request("own-files", { "user-agent": agent })), [], String(agent));
});

test("an address counts ten times a minute", async () => {
  const mine = { "x-real-ip": "192.0.2.1" };
  const total = async (now, times) => {
    let rows = 0;
    for (let i = 0; i < times; i++) rows += (await written(request("own-files", mine), now)).length;
    return rows;
  };
  const start = noon + MINUTE;
  assert.equal(await total(start, 10), 10);
  assert.equal(await total(start + MINUTE - 1, 2), 0);
  assert.equal((await written(request("own-files", { "x-real-ip": "192.0.2.2" }), start)).length, 1);
  assert.equal(await total(start + MINUTE, 12), 10);
});

test("a refused request does not use up the limit", async () => {
  const mine = { "x-real-ip": "192.0.2.3" };
  const now = noon + 5 * MINUTE;
  for (let i = 0; i < 20; i++) await written(request("unknown", mine), now);
  assert.equal((await written(request("own-files", mine), now)).length, 1);
});

test("the store gets one request with the kind and the day", async () => {
  const { calls } = await world({}, () => redis("https://store.example", "secret-token").add("own-files", "2026-10-05"));
  assert.equal(calls.length, 1);
  const [url, { signal, ...sent }] = calls[0];
  assert.equal(url, "https://store.example");
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(sent, {
    method: "POST",
    headers: { authorization: "Bearer secret-token", "content-type": "application/json" },
    body: '["HINCRBY","usage","2026-10-05 own-files",1]',
  });
  await assert.rejects(redis("https://store.example", "x", async () => new Response("", { status: 401 })).add("own-files", "2026-10-05"));
});

test("production writes and answers 204", async () => {
  const { result, calls, logged } = await world({ env: production }, () => POST(request("pull-request")));
  empty(result);
  assert.equal(calls.length, 1);
  assert.match(calls[0][1].body, /^\["HINCRBY","usage","\d{4}-\d\d-\d\d pull-request",1\]$/);
  assert.deepEqual(logged, []);
});

test("nothing is sent outside production, without the variables or for a refused request", async () => {
  const cases = [
    [{}, request()],
    [{ ...production, VERCEL_ENV: "preview" }, request()],
    [{ ...production, VERCEL_ENV: undefined }, request()],
    [{ ...production, KV_REST_API_URL: "" }, request()],
    [{ ...production, KV_REST_API_TOKEN: "" }, request()],
    [production, request("unknown")],
    [production, request("own-files", { origin: null })],
  ];
  for (const [env, sent] of cases) {
    const { result, calls, logged } = await world({ env }, () => POST(sent));
    empty(result);
    assert.deepEqual([calls, logged], [[], []]);
  }
});

test("a failed store gives 204 and one fixed line in the log", async () => {
  const failures = [
    () => { throw new Error("secret-token at https://store.example"); },
    () => new Response('{"error":"secret-token"}', { status: 500 }),
  ];
  for (const answer of failures) {
    const { result, calls, logged } = await world({ env: production, answer }, () => POST(request()));
    empty(result);
    assert.equal(calls.length, 1);
    assert.deepEqual(logged, [["A comparison was not counted."]]);
  }
});

test("a body that cannot be read gives 204", async () => {
  const sent = request();
  await sent.text();
  const { result, calls, logged } = await world({ env: production }, () => POST(sent));
  empty(result);
  assert.deepEqual([calls, logged], [[], [["A comparison was not counted."]]]);
});
