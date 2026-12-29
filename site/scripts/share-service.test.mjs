// The share service, called with real Request objects. The storage and the gate's storage are stand-ins
// that behave as Cloudflare's documentation says; every rule stands beside the sentence it comes from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { decide } from "../../share/src/gate.mjs";
import { serve } from "../../share/src/service.mjs";
import { kvStore } from "../../share/src/store.mjs";

const MiB = 1048576, PIECE = 8 * MiB, MINUTE = 60000, WEEK = 7 * 86400000;
const SITE = "https://compair-cad.vercel.app";
const START = Date.UTC(2026, 11, 24, 10, 0, 30);
const KEY = "a-test-value-for-the-sender-key-0123456789";
// Every request comes from an address of its own, unless a test names one.
let addresses = 0;
const address = () => `10.${++addresses >> 16}.${(addresses >> 8) & 255}.${addresses & 255}`;
const folder = new URL("../../share/", import.meta.url);

// Workers KV (developers.cloudflare.com/kv/api: write, read and delete key-value pairs).
function namespace(clock) {
  const rows = new Map();
  const kv = {
    rows, puts: [], gets: [], deletes: [], hidden: 0, broken: false, landing: null,
    async put(key, value, options = {}) {
      kv.puts.push({ key, ...options });
      if (kv.broken) throw new Error("KV PUT failed: 500 Internal Server Error");
      // expiration, in seconds since 1970: "Expiration targets that are less than 60 seconds into the future are not supported."
      if (!(Number.isInteger(options.expiration) && options.expiration * 1000 - clock.now >= 60000)) throw new Error("KV PUT failed: 400 Invalid expiration");
      // "The maximum size of the serialized JSON representation of the metadata object is 1024 bytes."
      if (JSON.stringify(options.metadata).length > 1024) throw new Error("KV PUT failed: 413 Metadata too large");
      // "Writes made to the same key within 1 second will cause rate limiting (429) errors to be thrown."
      if (clock.now - (rows.get(key)?.written ?? -Infinity) < 1000) throw new Error("KV PUT failed: 429 Too Many Requests");
      await kv.landing; // a test keeps writes in flight with this
      const bytes = new Uint8Array(await new Response(value).arrayBuffer()); // a body that breaks off rejects here
      // "The maximum size of a value is 25 MiB."
      if (bytes.length > 25 * MiB) throw new Error("KV PUT failed: 413 Value too large");
      rows.set(key, { bytes, metadata: structuredClone(options.metadata), written: clock.now, until: options.expiration * 1000 });
    },
    async getWithMetadata(key, options) {
      kv.gets.push({ key, ...options });
      if (kv.broken) throw new Error("KV GET failed: 500 Internal Server Error");
      // cacheTtl: "default: 60, minimum: 30"
      if (options.cacheTtl < 30) throw new Error("KV GET failed: 400 Invalid cache_ttl");
      // "Once the expiration time of an expiring key is reached, it will be deleted from the system."
      // "After its deletion, attempts to read the key will behave as if the key does not exist."
      if (rows.get(key)?.until <= clock.now) rows.delete(key);
      // A write elsewhere "may take up to 60 seconds by default (or the cacheTtl you set) to display".
      const row = kv.hidden-- > 0 ? undefined : rows.get(key);
      // A missing key: "the promise will resolve with the literal value null".
      if (!row) return { value: null, metadata: null };
      return { value: new Blob([row.bytes]).stream(), metadata: structuredClone(row.metadata) };
    },
    async delete(key) {
      kv.deletes.push(key);
      if (kv.broken) throw new Error("KV DELETE failed: 500 Internal Server Error");
      // "Calling delete() on a non-existing key is returned as a successful delete."
      rows.delete(key);
    },
  };
  return kv;
}

// The key-value methods of a Durable Object with SQLite storage ("Synchronous KV API"): get gives
// undefined for a missing key, values are structured clones, list is sorted by key.
function storage() {
  const rows = new Map();
  // setAlarm and getAlarm ("Alarms"): one time per object, null when none is set.
  let alarm = null;
  return {
    rows,
    getAlarm: async () => alarm,
    setAlarm: async (at) => void (alarm = at),
    get: (key) => structuredClone(rows.get(key)),
    put: (key, value) => void rows.set(key, structuredClone(value)),
    delete: (key) => rows.delete(key),
    list: ({ prefix = "" } = {}) => [...rows].filter(([key]) => key.startsWith(prefix))
      .sort(([a], [b]) => (a < b ? -1 : 1)).map((row) => structuredClone(row)),
  };
}

function world(settings = {}) {
  const clock = { now: START };
  const w = { clock, kv: namespace(clock), rows: storage(), asked: [], waited: [], rings: new Set(), down: false, deaf: null, lost: null };
  w.vars = { VERSION: "1", UPLOADS: "on", ORIGINS: SITE, SENDER_KEY: KEY, ...settings };
  const parts = {
    vars: w.vars, store: kvStore(w.kv), now: () => clock.now, wait: (work) => w.waited.push(work),
    // A timer that the test rings by hand, after it moved the clock.
    every(ms, ring) {
      const timer = { ms, ring };
      w.rings.add(timer);
      return () => w.rings.delete(timer);
    },
    gate: async (rule, args) => {
      w.asked.push(rule);
      if (w.down || w.deaf === rule) throw new Error("the gate cannot start");
      const answer = decide(w.rows, w.vars.UPLOADS === "on", rule, structuredClone(args), clock.now);
      if (w.lost === rule) throw new Error(`the answer got lost: ${(w.lost = null)}`);
      return answer;
    },
  };
  w.tick = (ms) => {
    clock.now += ms;
    for (const timer of [...w.rings]) timer.ring();
  };
  w.call = (method, path, { body, headers } = {}) => serve(new Request(`https://share.example${path}`, {
    method, body, headers: { "cf-connecting-ip": address(), ...headers },
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  }), parts);
  w.post = (bytes, headers) => w.call("POST", "/v1/shares", { body: JSON.stringify({ bytes }), headers });
  w.share = async (bytes) => {
    const answer = await w.post(bytes);
    assert.equal(answer.status, 201);
    return answer.json();
  };
  w.put = (share, i, body, headers = {}) => w.call("PUT", `/v1/shares/${share.id}/${i}`, {
    body, headers: { authorization: `Bearer ${share.upload}`, "content-length": String(body.length), ...headers },
  });
  w.get = (share, i, headers) => w.call("GET", `/v1/shares/${share.id}/${i}`, { headers });
  w.remove = (share, token = share.delete) => w.call("DELETE", `/v1/shares/${share.id}`, { headers: { authorization: `Bearer ${token}` } });
  // A whole share of random bytes, stored.
  w.stored = async (bytes) => {
    const share = await w.share(bytes), data = randomFillSync(new Uint8Array(bytes));
    for (let i = 0; i < share.pieces; i++) assert.equal((await w.put(share, i, data.subarray(i * PIECE, (i + 1) * PIECE))).status, 204);
    return { ...share, data };
  };
  w.day = () => w.rows.get(`day/${new Date(clock.now).toISOString().slice(0, 10)}`) ?? { bytes: 0, writes: 0, deletes: 0 };
  w.flying = () => Object.values(w.rows.get("live") ?? {}).reduce((all, share) => all + Object.keys(share.fly).length, 0);
  return w;
}

const refusal = async (answer, status, error) => {
  assert.deepEqual([answer.status, await answer.json()], [status, { error }]);
  assert.equal(answer.headers.get("content-type"), "application/json");
  assert.equal(answer.headers.get("cache-control"), "no-store");
};
const bytesOf = async (answer) => new Uint8Array(await answer.arrayBuffer());
const some = (length) => randomFillSync(new Uint8Array(length));
const until = async (ready) => { while (!ready()) await new Promise((resolve) => setImmediate(resolve)); };
const NOTHING = { bytes: 0, writes: 0, deletes: 0 };
// A body that never comes, and one that breaks off.
const stalled = () => new ReadableStream({ pull: () => new Promise(() => {}) });
const cut = (bytes) => new ReadableStream({
  pull(controller) {
    controller.enqueue(bytes);
    controller.error(new Error("the sender is gone"));
  },
});
const raw = (w, share, i, body, length) => w.call("PUT", `/v1/shares/${share.id}/${i}`, {
  body, headers: { authorization: `Bearer ${share.upload}`, "content-length": String(length) },
});

test("a share of 20 MiB goes up in 3 pieces and every piece comes back byte for byte", async () => {
  const w = world();
  const posted = await w.post(20 * MiB);
  const share = await posted.json();
  assert.equal(posted.status, 201);
  assert.equal(posted.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(share).sort(), ["delete", "expires", "id", "piece", "pieces", "upload"]);
  assert.match(share.id, /^[0-9a-z]+-[A-Za-z0-9_-]{22}$/);
  assert.equal(parseInt(share.id, 36), Math.floor(START / MINUTE)); // the minute of sharing
  assert.match(share.upload, /^[A-Za-z0-9_-]{22}$/); // 128 random bits each
  assert.match(share.delete, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(share.upload, share.delete);
  assert.deepEqual([share.pieces, share.piece], [3, PIECE]);
  const expires = new Date(Math.floor(START / MINUTE) * MINUTE + WEEK).toISOString();
  assert.equal(share.expires, expires);
  assert.deepEqual(w.kv.puts, []); // asking for room writes nothing to the store

  const data = some(20 * MiB);
  for (const i of [2, 0, 1]) {
    const put = await w.put(share, i, data.subarray(i * PIECE, (i + 1) * PIECE));
    assert.deepEqual([put.status, await put.text()], [204, ""]);
  }
  assert.deepEqual(w.kv.puts.map((put) => put.key), [2, 0, 1].map((i) => `s/${share.id}/${i}`));
  assert.deepEqual(w.kv.puts[0].metadata, { n: 3, bytes: 20 * MiB });
  assert.deepEqual(w.day(), { bytes: 20 * MiB, writes: 3, deletes: 0 });
  assert.equal(w.rings.size, 0); // no timer is left running
  const asked = w.asked.length;
  for (const i of [0, 1, 2]) {
    const got = await w.get(share, i);
    assert.equal(got.status, 200);
    assert.deepEqual(Object.fromEntries(got.headers), {
      "cache-control": "no-store", "compair-bytes": String(20 * MiB), "compair-expires": expires, "compair-pieces": "3",
      "content-disposition": "attachment", "content-security-policy": "default-src 'none'; sandbox",
      "content-type": "application/octet-stream", vary: "origin", "x-content-type-options": "nosniff",
    });
    assert.deepEqual(await bytesOf(got), data.subarray(i * PIECE, (i + 1) * PIECE));
  }
  assert.equal(w.asked.length, asked); // reading never asks the gate
  // The tokens are known to the sender alone: the gate has their hashes.
  const kept = JSON.stringify([...w.rows.rows]);
  assert.ok(kept.includes(share.id) && !kept.includes(share.upload) && !kept.includes(share.delete));
});

// wrangler.toml as it stands: settings at the top, then sections of `name = value` lines.
function settingsOf(toml) {
  const file = { "": {} };
  let section = "";
  for (const line of toml.split("\n")) {
    const heading = /^\[+([^\]]+)\]+$/.exec(line), setting = /^(\w+) *= *(.+)$/.exec(line);
    if (heading) assert.ok(!(heading[1] in file), `${line} twice`);
    if (heading) file[(section = heading[1])] = {};
    else if (setting) file[section][setting[1]] = JSON.parse(setting[2]);
    else assert.match(line, /^(#.*)?$/);
  }
  return file;
}

test("the committed settings are these and no others: uploads, sign-in and logs off, no preview addresses", async () => {
  const file = settingsOf(readFileSync(new URL("wrangler.toml", folder), "utf8"));
  assert.match(file.kv_namespaces.id, /^[\w-]+$/); // the id of the owner's namespace, or the placeholder
  delete file.kv_namespaces.id;
  assert.deepEqual(file, {
    // 2026-12-17 is the day of the runtime that the pinned tool brings along.
    "": { name: "compair-share", main: "src/index.mjs", compatibility_date: "2026-12-17", workers_dev: true, preview_urls: false },
    observability: { enabled: false },
    kv_namespaces: { binding: "SHARES" },
    "durable_objects.bindings": { name: "GATE", class_name: "Gate" },
    "exports.Gate": { type: "durable-object", storage: "sqlite" },
    vars: { VERSION: "1", UPLOADS: "off", SIGNIN: "off", ORIGINS: SITE, GITHUB_CLIENT_ID: "" },
  });

  const w = world();
  const share = await w.stored(5000), open = await w.share(5000);
  w.vars.UPLOADS = file.vars.UPLOADS;
  const asked = w.asked.length;
  await refusal(await w.post(5000), 503, "uploads_off");
  await refusal(await w.put(open, 0, share.data), 503, "uploads_off");
  assert.equal(w.asked.length, asked);
  assert.deepEqual(await bytesOf(await w.get(share, 0)), share.data);
  assert.deepEqual(await (await w.call("GET", "/v1/health")).json(), { ok: true, version: "1", uploads: "off" });
  assert.equal((await w.remove(share)).status, 204); // the sharer can still delete
});

test("uploads are on for the word \"on\" and for nothing else", async () => {
  for (const value of [undefined, null, "", "ON", "On", "true", "1", "yes", " on", "on ", "off", "on,off"]) {
    const w = world({ UPLOADS: "on" });
    const open = await w.share(5000);
    w.vars.UPLOADS = value;
    const asked = w.asked.length;
    await refusal(await w.post(5000), 503, "uploads_off");
    await refusal(await w.put(open, 0, some(5000)), 503, "uploads_off");
    assert.equal(w.asked.length, asked, `UPLOADS = ${JSON.stringify(value)}`);
    assert.equal((await (await w.call("GET", "/v1/health")).json()).uploads, "off");
    assert.equal(w.kv.rows.size, 0);
  }
});

test("a piece without a length, with another length, a wrong token or index, or after 30 minutes is refused unread", async () => {
  const w = world();
  const share = await w.share(PIECE + 5000);
  const piece = some(5000);
  const path = `/v1/shares/${share.id}/1`, authorization = `Bearer ${share.upload}`;
  await refusal(await w.call("PUT", path, { body: piece, headers: { authorization } }), 411, "length_required");
  const stream = () => new ReadableStream({ start(controller) { controller.enqueue(piece); controller.close(); } });
  await refusal(await w.call("PUT", path, { body: stream(), headers: { authorization } }), 411, "length_required");
  await refusal(await w.put(share, 1, piece, { "content-length": "4999" }), 400, "bad_length");
  await refusal(await w.put(share, 1, piece, { "content-length": "5001" }), 400, "bad_length");
  await refusal(await w.put(share, 1, piece, { "content-length": "5e3" }), 400, "bad_length");
  await refusal(await w.put(share, 1, piece, { "content-length": "-5000" }), 400, "bad_length");
  await refusal(await w.put(share, 0, piece), 400, "bad_length"); // the first piece is 8 MiB
  await refusal(await w.put(share, 1, piece, { authorization: `Bearer ${share.delete}` }), 403, "bad_token");
  await refusal(await w.put(share, 1, piece, { authorization: share.upload }), 403, "bad_token");
  await refusal(await w.call("PUT", path, { body: piece, headers: { "content-length": "5000" } }), 403, "bad_token");
  await refusal(await w.put(share, 2, piece), 400, "bad_index");
  await refusal(await w.put(share, 6, piece), 400, "bad_index");
  await refusal(await w.put(share, "01", piece), 400, "bad_index");
  await refusal(await w.put({ ...share, id: "nothing" }, 1, piece), 400, "bad_id");
  await refusal(await w.put({ ...share, id: share.id.replace(/.$/, "!") }, 1, piece), 400, "bad_id");
  const other = await w.share(5000);
  await refusal(await w.put({ ...share, id: other.id }, 0, piece), 403, "bad_token"); // a token is for its share only
  const asked = w.asked.length; // a length without any body is refused before the gate hears of it
  await refusal(await w.call("PUT", path, { headers: { authorization, "content-length": "5000" } }), 400, "bad_length");
  assert.equal(w.asked.length, asked);
  w.clock.now += 30 * MINUTE + 1;
  await refusal(await w.put(share, 1, piece), 410, "too_late");
  assert.deepEqual(w.kv.puts, []);
  assert.deepEqual(w.day(), NOTHING);
});

test("a piece whose write failed can be sent a second and a third time, and a stored piece never again", async () => {
  const w = world();
  const share = await w.share(PIECE + 5000);
  const piece = some(5000);
  w.kv.broken = true;
  await refusal(await w.put(share, 1, piece), 503, "store_refused");
  w.kv.broken = false;
  // An upload that breaks off in the middle leaves nothing behind.
  await refusal(await raw(w, share, 1, cut(piece.subarray(0, 100)), 5000), 503, "store_refused");
  assert.equal(w.kv.rows.size, 0);
  assert.deepEqual(w.day(), { bytes: 0, writes: 2, deletes: 0 });
  assert.equal((await w.put(share, 1, piece)).status, 204); // the third time
  assert.deepEqual(await bytesOf(await w.get(share, 1)), piece);
  await refusal(await w.put(share, 1, piece), 409, "stored");
  assert.equal(w.kv.puts.length, 3);

  w.kv.broken = true;
  const first = some(PIECE);
  for (let attempt = 0; attempt < 3; attempt++) await refusal(await w.put(share, 0, first), 503, "store_refused");
  w.kv.broken = false;
  await refusal(await w.put(share, 0, first), 429, "attempts");
  assert.equal(w.kv.puts.length, 6);
  assert.deepEqual(w.day(), { bytes: 5000, writes: 6, deletes: 0 });
  // The gate heard of every end, also where the sender had gone away.
  const failed = "store_refused";
  assert.deepEqual(await Promise.all(w.waited), [failed, failed, null, failed, failed, failed]);
  assert.deepEqual([w.flying(), w.rings.size], [0, 0]);
});

test("a body that is longer or shorter than announced is not stored, whatever the store would take", async () => {
  const w = world();
  const share = await w.share(4136), right = some(4136);
  let pulled = 0;
  const long = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(65536)); // 25 MiB, if anybody reads that far
      if (pulled === 400) controller.close();
    },
  });
  await refusal(await raw(w, share, 0, long, 4136), 400, "bad_length");
  assert.ok(pulled < 5, `${pulled} chunks were read`);
  assert.deepEqual([w.kv.rows.size, w.day()], [0, { bytes: 0, writes: 1, deletes: 0 }]);
  await refusal(await raw(w, share, 0, some(10), 4136), 400, "bad_length");
  assert.deepEqual([w.kv.rows.size, w.day()], [0, { bytes: 0, writes: 2, deletes: 0 }]);
  // The right bytes in several parts are the piece.
  const parts = new ReadableStream({
    start(controller) {
      for (const [from, to] of [[0, 1], [1, 4000], [4000, 4136]]) controller.enqueue(right.subarray(from, to));
      controller.close();
    },
  });
  assert.equal((await raw(w, share, 0, parts, 4136)).status, 204);
  assert.deepEqual(await bytesOf(await w.get(share, 0)), right);
  assert.deepEqual(w.day(), { bytes: 4136, writes: 3, deletes: 0 });

  for (const [length, status] of [[4135, 400], [4137, 400], [0, 400], [4136, 204]]) {
    const next = await w.share(4136);
    assert.equal((await raw(w, next, 0, some(length), 4136)).status, status, `${length} bytes`);
    assert.equal(w.kv.rows.has(`s/${next.id}/0`), status === 204);
  }
  for (const row of w.kv.rows.values()) assert.equal(row.bytes.length, 4136);
  assert.equal(w.day().bytes, 2 * 4136); // what is stored is what is charged
  assert.deepEqual([w.flying(), w.rings.size], [0, 0]);
});

test("a piece that stalls is let go and nothing is charged for it", async () => {
  const w = world();
  const shares = [await w.share(48 * MiB), await w.share(48 * MiB)];
  const waiting = shares.flatMap((share) => [0, 1, 2, 3, 4, 5].map((i) => raw(w, share, i, stalled(), PIECE)));
  await until(() => w.flying() === 12);
  const small = await w.share(5000);
  await refusal(await w.put(small, 0, some(5000)), 429, "busy");
  w.tick(20000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.flying(), 12); // 20 seconds without a byte are allowed
  w.tick(10000);
  for (const answer of await Promise.all(waiting)) await refusal(answer, 503, "store_refused");
  assert.deepEqual([w.flying(), w.rings.size, w.kv.rows.size], [0, 0, 0]);
  assert.deepEqual(w.day(), { bytes: 0, writes: 12, deletes: 0 });
  assert.equal((await w.put(small, 0, some(5000))).status, 204);
  assert.equal((await w.post(48 * MiB)).status, 201); // no byte came, so no room is kept

  // A body that keeps coming, but too slowly to end within 4 minutes.
  const slow = await w.share(5000);
  let feed;
  const drip = raw(w, slow, 0, new ReadableStream({ start(controller) { feed = controller; } }), 5000);
  await until(() => w.flying() === 1);
  for (let seconds = 0; seconds < 230; seconds += 10) {
    feed.enqueue(some(10));
    await new Promise((resolve) => setImmediate(resolve));
    w.tick(10000);
  }
  assert.equal(w.flying(), 1);
  w.tick(10000);
  await refusal(await drip, 503, "store_refused");
  assert.deepEqual([w.flying(), w.rings.size, w.kv.rows.size], [0, 0, 1]);
});

test("pieces at the same moment never get more room than the day has", async () => {
  const w = world();
  await w.stored(48 * MiB);
  // Room is not kept for those who only ask: all are let in, and the pieces that come first get it.
  const shares = await Promise.all(Array.from({ length: 10 }, () => w.share(PIECE)));
  const piece = some(PIECE);
  let land;
  w.kv.landing = new Promise((resolve) => { land = resolve; });
  const answers = shares.map((share) => w.put(share, 0, piece));
  await until(() => w.flying() === 6); // 48 MiB stored and 48 on their way; a seventh piece would pass 100 MiB
  await until(() => w.asked.filter((rule) => rule === "begin").length === 16);
  land();
  const done = await Promise.all(answers);
  assert.deepEqual(done.map((answer) => answer.status).sort(), [204, 204, 204, 204, 204, 204, 429, 429, 429, 429]);
  const full = done.find((answer) => answer.status === 429);
  assert.equal(full.headers.get("retry-after"), "60"); // the room could have come back, had a piece failed
  await refusal(full, 429, "day_full");
  assert.deepEqual(w.day(), { bytes: 96 * MiB, writes: 12, deletes: 0 });
  assert.equal((await w.post(4 * MiB + 1)).status, 429);
  await w.stored(4 * MiB);
  const over = await w.post(5000);
  assert.equal(over.headers.get("retry-after"), String(14 * 3600 - 30)); // until midnight UTC
  await refusal(over, 429, "day_full");
  assert.equal([...w.kv.rows.values()].reduce((all, row) => all + row.bytes.length, 0), 100 * MiB);
});

test("pieces at the same moment: twelve are in flight, the next waits, and all are counted once", async () => {
  const w = world();
  const shares = await Promise.all(Array.from({ length: 14 }, () => w.share(MiB)));
  const piece = some(MiB);
  let land;
  w.kv.landing = new Promise((resolve) => { land = resolve; });
  const flying = shares.slice(0, 12).map((share) => w.put(share, 0, piece));
  await until(() => w.flying() === 12);
  const late = await w.put(shares[12], 0, piece);
  assert.equal(late.headers.get("retry-after"), "10");
  await refusal(late, 429, "busy");
  await refusal(await w.remove(shares[0]), 429, "busy"); // nor is a share deleted under a piece in flight
  assert.equal(w.kv.rows.size, 0);
  assert.deepEqual(w.day(), { bytes: 0, writes: 12, deletes: 0 });
  land();
  assert.deepEqual((await Promise.all(flying)).map((answer) => answer.status), Array(12).fill(204));
  assert.deepEqual(w.day(), { bytes: 12 * MiB, writes: 12, deletes: 0 });

  // The same piece twice at once: one is in flight, the other is told to wait.
  w.kv.landing = new Promise((resolve) => { land = resolve; });
  const first = w.put(shares[13], 0, piece);
  await until(() => w.flying() === 1);
  await refusal(await w.put(shares[13], 0, piece), 429, "busy");
  land();
  assert.equal((await first).status, 204);
  assert.equal((await w.put(shares[12], 0, piece)).status, 204);
  assert.equal(w.kv.puts.length, 14); // no refused piece reached the store
  assert.deepEqual(w.day(), { bytes: 14 * MiB, writes: 14, deletes: 0 });
  assert.deepEqual([w.flying(), w.rings.size], [0, 0]);
});

test("the day's limit holds through the service and names midnight", async () => {
  const w = world();
  await w.stored(48 * MiB);
  await w.stored(48 * MiB);
  await w.stored(4 * MiB);
  const full = await w.post(5000);
  assert.equal(full.headers.get("retry-after"), String(14 * 3600 - 30));
  await refusal(full, 429, "day_full");
  w.clock.now = Date.UTC(2026, 11, 25) + 1;
  assert.equal((await w.post(5000)).status, 201);
});

test("after 7 days a share is gone: by the time in its id, and by the expiry of every piece", async () => {
  const w = world();
  const share = await w.share(PIECE + 5000);
  const created = Math.floor(START / MINUTE) * MINUTE;
  assert.equal((await w.put(share, 0, some(PIECE))).status, 204);
  // A piece that is 29 minutes on its way gets the same end as the first: the expiry is a point in time.
  let land;
  w.kv.landing = new Promise((resolve) => { land = resolve; });
  const slow = w.put(share, 1, some(5000));
  await until(() => w.flying() === 1);
  w.clock.now += 29 * MINUTE;
  land();
  assert.equal((await slow).status, 204);
  w.kv.landing = null;
  assert.deepEqual(w.kv.puts.map((put) => put.expiration), [(created + WEEK) / 1000, (created + WEEK) / 1000]);
  assert.deepEqual([...w.kv.rows.values()].map((row) => row.until), [created + WEEK, created + WEEK]);
  assert.equal((await w.get(share, 1)).status, 200);
  assert.deepEqual(w.kv.gets, [{ key: `s/${share.id}/1`, type: "stream", cacheTtl: 30 }]);

  w.clock.now = created + WEEK - 1;
  assert.equal((await w.get(share, 0)).status, 200);
  w.clock.now = created + WEEK;
  await refusal(await w.get(share, 0), 404, "not_there"); // the store has let it go
  w.clock.now = START + WEEK + 1000;
  const reads = w.kv.gets.length;
  await refusal(await w.get(share, 0), 410, "expired");
  assert.equal(w.kv.gets.length, reads); // refused by the time in the id, without a read
  // A made-up time finds nothing, because the id is part of the key.
  const fresh = `${Math.floor(w.clock.now / MINUTE).toString(36)}-${share.id.split("-").slice(1).join("-")}`;
  await refusal(await w.get({ id: fresh }, 0), 404, "not_there");
});

test("reading: what is not there, what is not an id, and a piece that is not visible yet", async () => {
  const w = world();
  const share = await w.stored(5000);
  await refusal(await w.get(share, 1), 404, "not_there");
  w.kv.hidden = 2;
  await refusal(await w.get(share, 0), 404, "not_there");
  await refusal(await w.get(share, 0), 404, "not_there");
  assert.equal((await w.get(share, 0)).status, 200);
  const reads = w.kv.gets.length;
  for (const id of ["x", "abc-short", `${share.id}x`, `X${share.id.slice(1)}`, share.id.replace("-", "_"), `-${share.id.slice(1)}`]) {
    await refusal(await w.get({ id }, 0), 400, "bad_id");
  }
  await refusal(await w.get({ id: "%2e%2e" }, 0), 404, "not_found"); // a URL reads this as "one folder up"
  await refusal(await w.get(share, 6), 400, "bad_index");
  await refusal(await w.get(share, "0x0"), 400, "bad_index");
  await refusal(await w.get(share, -1), 400, "bad_index");
  assert.equal(w.kv.gets.length, reads);
  assert.equal(w.asked.filter((rule) => rule !== "admit" && rule !== "begin" && rule !== "end").length, 0);
  // A value that this service did not write has nothing to say about its share: no answer is made from it.
  for (const metadata of [null, {}, { n: "1", bytes: 5000 }, { n: 1 }]) {
    w.kv.rows.get(`s/${share.id}/0`).metadata = metadata;
    await refusal(await w.get(share, 0), 503, "store_refused");
  }
});

test("deleting removes every stored piece and then forgets the share; a wrong token removes nothing", async () => {
  const w = world();
  const share = await w.stored(PIECE + 5000);
  await refusal(await w.remove(share, share.upload), 403, "bad_token");
  const asked = w.asked.length; // what cannot be a token does not reach the gate
  await refusal(await w.remove(share, "short"), 403, "bad_token");
  await refusal(await w.remove(share, `${share.delete}x`), 403, "bad_token");
  await refusal(await w.call("DELETE", `/v1/shares/${share.id}`), 403, "bad_token");
  await refusal(await w.put(share, 0, share.data.subarray(0, PIECE), { authorization: "Bearer no" }), 403, "bad_token");
  assert.equal(w.asked.length, asked);
  assert.deepEqual(w.kv.deletes, []);
  assert.equal(w.kv.rows.size, 2);

  w.kv.broken = true;
  await refusal(await w.remove(share), 503, "store_refused");
  assert.ok(w.rows.rows.has(`share/${share.id}`)); // nothing is forgotten
  w.kv.broken = false;
  w.kv.deletes.length = 0;
  const gone = await w.remove(share); // the same token works again
  assert.deepEqual([gone.status, await gone.text()], [204, ""]);
  assert.deepEqual(w.kv.deletes, [`s/${share.id}/0`, `s/${share.id}/1`]);
  assert.equal(w.kv.rows.size, 0);
  assert.ok(!w.rows.rows.has(`share/${share.id}`));
  assert.deepEqual(w.asked.slice(-2), ["close", "forget"]);
  await refusal(await w.get(share, 0), 404, "not_there");
  await refusal(await w.remove(share), 404, "not_there");
  await refusal(await w.put(share, 0, share.data.subarray(0, PIECE)), 410, "too_late");
  assert.deepEqual(w.day(), { bytes: PIECE + 5000, writes: 2, deletes: 4 }); // the room is not given back to the day

  // Deleting in the middle of an upload ends the upload. Only the piece that is there is removed.
  w.clock.now += 86400000;
  w.kv.deletes.length = 0;
  const half = await w.share(2 * PIECE + 5000);
  assert.equal((await w.put(half, 2, some(5000))).status, 204);
  await refusal(await raw(w, half, 1, cut(some(100)), PIECE), 503, "store_refused");
  assert.equal((await w.remove(half)).status, 204);
  assert.deepEqual(w.kv.deletes, [`s/${half.id}/2`]);
  await refusal(await w.put(half, 0, some(PIECE)), 410, "too_late");
  assert.equal(w.kv.rows.size, 0);

  // Room that was asked for and never used: deleting it asks nothing of the store.
  w.kv.deletes.length = 0;
  for (let i = 0; i < 167; i++) assert.equal((await w.remove(await w.share(48 * MiB))).status, 204);
  assert.deepEqual([w.kv.deletes.length, w.day().deletes], [0, 1]);
});

test("a piece that ends after its share was deleted does not stay in the store", async () => {
  const w = world();
  const share = await w.share(5000), data = some(5000);
  let land;
  w.kv.landing = new Promise((resolve) => { land = resolve; });
  const slow = w.put(share, 0, data); // the store takes its time, and nothing here watches the clock
  await until(() => w.flying() === 1);
  await refusal(await w.remove(share), 429, "busy"); // not while the gate knows it is on its way
  w.clock.now += 5 * 60000; // the gate has given the piece up
  assert.equal((await w.remove(share)).status, 204);
  assert.deepEqual(w.kv.deletes, [`s/${share.id}/0`]); // it might have been there
  land();
  await refusal(await slow, 410, "too_late"); // it did land: it is taken out again, and its sender is told
  assert.equal(w.kv.rows.size, 0);
  assert.deepEqual(w.kv.deletes, [`s/${share.id}/0`, `s/${share.id}/0`]);
  await refusal(await w.get(share, 0), 404, "not_there");
  await refusal(await w.remove(share), 404, "not_there");
  assert.deepEqual(w.day(), { bytes: 5000, writes: 1, deletes: 2 }); // the write and both removals happened
});

test("deletes are counted, and when the day's are used up the sharer is told so", async () => {
  const w = world();
  const share = await w.stored(5 * PIECE + 5000);
  w.kv.broken = true; // every try asks the store for six removals
  for (let i = 0; i < 83; i++) await refusal(await w.remove(share), 503, "store_refused");
  w.kv.broken = false;
  assert.equal(w.day().deletes, 498);
  const full = await w.remove(share);
  assert.equal(full.headers.get("retry-after"), String(14 * 3600 - 30));
  await refusal(full, 429, "day_full");
  assert.equal(w.kv.deletes.length, 498);
  assert.equal(w.kv.rows.size, 6);
  w.clock.now = Date.UTC(2026, 11, 25) + 1;
  assert.equal((await w.remove(share)).status, 204);
  assert.equal(w.kv.rows.size, 0);
});

test("only the site's address gets CORS headers; other origins get nothing and cannot write", async () => {
  const w = world({ ORIGINS: `${SITE}, https://second.example` });
  const share = await w.stored(5000);
  const cors = (answer) => [...answer.headers.keys()].filter((name) => name.startsWith("access-control-"));

  const asking = { origin: SITE, "access-control-request-method": "PUT", "access-control-request-headers": "authorization" };
  const preflight = await w.call("OPTIONS", `/v1/shares/${share.id}/0`, { headers: asking });
  assert.deepEqual([preflight.status, await preflight.text()], [204, ""]);
  assert.equal(preflight.headers.get("access-control-allow-origin"), SITE);
  assert.equal(preflight.headers.get("access-control-allow-methods"), "GET, POST, PUT, DELETE");
  assert.equal(preflight.headers.get("access-control-allow-headers"), "authorization, content-type");
  assert.equal(preflight.headers.get("access-control-max-age"), "86400");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
  assert.equal(preflight.headers.get("vary"), "origin");
  for (const path of ["/v1/shares", `/v1/shares/${share.id}`, "/v1/health"]) {
    assert.equal((await w.call("OPTIONS", path, { headers: { origin: "https://second.example" } })).headers.get("access-control-allow-origin"), "https://second.example");
  }

  const got = await w.get(share, 0, { origin: SITE });
  assert.equal(got.headers.get("access-control-allow-origin"), SITE);
  assert.equal(got.headers.get("access-control-expose-headers"), "compair-pieces, compair-bytes, compair-expires, retry-after");
  const posted = await w.post(5000, { origin: SITE });
  assert.deepEqual([posted.status, posted.headers.get("access-control-allow-origin")], [201, SITE]);
  const refused = await w.put(share, 0, share.data, { origin: SITE });
  assert.deepEqual([refused.status, refused.headers.get("access-control-allow-origin")], [409, SITE]); // errors are readable too

  const asked = w.asked.length, puts = w.kv.puts.length;
  const others = ["https://evil.example", `${SITE}.evil.example`, "http://compair-cad.vercel.app", `${SITE}/`, "null", "",
    "https://second.example,", SITE.slice(0, -1), SITE.slice(8), `${SITE}, https://second.example`];
  for (const origin of others) {
    const seen = await w.get(share, 0, { origin }); // reading is open; the browser of another site gets no permission
    assert.deepEqual([seen.status, cors(seen)], [200, []]);
    for (const answer of [
      await w.post(5000, { origin }), await w.put(share, 0, share.data, { origin }),
      await w.call("DELETE", `/v1/shares/${share.id}`, { headers: { origin, authorization: `Bearer ${share.delete}` } }),
      await w.call("OPTIONS", "/v1/shares", { headers: { origin, "access-control-request-method": "POST" } }),
    ]) {
      assert.deepEqual(cors(answer), []);
      await refusal(answer, 403, "bad_origin");
    }
  }
  assert.deepEqual([w.asked.length, w.kv.puts.length, w.kv.rows.size], [asked, puts, 1]);

  // No Origin at all (a script, the check on a runner): served, without CORS headers.
  const plain = await w.post(5000);
  assert.deepEqual([plain.status, cors(plain)], [201, []]);
  const nobody = world({ ORIGINS: "" });
  await refusal(await nobody.post(5000, { origin: SITE }), 403, "bad_origin");
  assert.equal((await nobody.post(5000)).status, 201);
});

test("a request for room must be small JSON with a whole number of bytes in range", async () => {
  const w = world();
  const post = (body, headers) => w.call("POST", "/v1/shares", { body, headers });
  // Above 4,096 bytes nothing is parsed: this body would be a valid request.
  const long = JSON.stringify({ bytes: 5000, more: "x".repeat(4096) });
  await refusal(await post(long), 413, "too_large");
  await refusal(await post(long, { "content-length": String(long.length) }), 413, "too_large");
  let pulled = 0, cancelled = 0;
  const endless = () => new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1024).fill(32));
    },
    cancel() { cancelled += 1; },
  });
  await refusal(await post(endless()), 413, "too_large");
  assert.ok(pulled <= 6, `${pulled} KiB were read`);
  assert.equal(cancelled, 1); // the rest is not waited for
  pulled = 0;
  await refusal(await post(endless(), { "content-length": "5000" }), 413, "too_large");
  assert.ok(pulled <= 1, "a body that is announced as too long is not read");
  const padded = JSON.stringify({ bytes: 5000, more: "x".repeat(4096 - 24) });
  assert.equal(padded.length, 4096);
  assert.equal((await post(padded)).status, 201);
  await refusal(await post(`${padded} `), 413, "too_large"); // one byte more

  for (const body of ["", "bytes=5000", "{", "null", "5000", "[5000]", "{}", '{"bytes":"5000"}', '{"bytes":5000.5}',
    '{"bytes":4135}', '{"bytes":-1}', '{"bytes":1e999}', '{"bytes":null}', '{"bytes":true}', '{"bytes":[5000]}']) {
    await refusal(await post(body), 400, "bad_request");
  }
  const broken = new ReadableStream({ pull(controller) { controller.error(new Error("the sender is gone")); } });
  await refusal(await post(broken), 400, "bad_request");
  await refusal(await w.post(48 * MiB + 1), 413, "too_large");
  await refusal(await w.post(2 ** 40), 413, "too_large");
  assert.equal((await w.post(4136)).status, 201);
  assert.equal((await (await w.post(48 * MiB)).json()).pieces, 6);
  assert.equal(w.asked.length, 3); // a refused request never reached the gate
});

test("when the store or the gate fails, the answer is 503 and never 500", async () => {
  const w = world();
  const share = await w.stored(PIECE + 5000);
  const open = await w.share(5000);
  w.kv.broken = true;
  await refusal(await w.get(share, 0), 503, "store_refused");
  await refusal(await w.put(open, 0, some(5000)), 503, "store_refused");
  await refusal(await w.remove(share), 503, "store_refused");
  w.kv.broken = false;
  w.down = true;
  await refusal(await w.post(5000), 503, "gate_down");
  await refusal(await w.put(open, 0, some(5000)), 503, "gate_down");
  await refusal(await w.remove(share), 503, "gate_down");
  assert.equal(w.kv.puts.length, 3); // nothing is written without the gate
  assert.deepEqual(await bytesOf(await w.get(share, 1)), share.data.subarray(PIECE)); // reading goes on
  w.down = false;
  assert.equal((await w.put(open, 0, some(5000))).status, 204);
});

test("a stored piece that the gate cannot count is taken out of the store again", async () => {
  const w = world();
  const share = await w.share(5000);
  w.deaf = "end";
  await refusal(await w.put(share, 0, some(5000)), 503, "gate_down");
  assert.deepEqual(w.asked.slice(-2), ["end", "end"]); // asked twice
  assert.deepEqual([w.kv.rows.size, w.kv.deletes.length], [0, 1]);
  assert.deepEqual(w.day(), { bytes: 0, writes: 1, deletes: 0 });
  w.deaf = null;
  await refusal(await w.put(share, 0, some(5000)), 429, "busy"); // for the gate the piece is still on its way
  w.clock.now += 5 * MINUTE;
  assert.equal((await w.put(share, 0, some(5000))).status, 204);
  assert.deepEqual(w.day(), { bytes: 5000, writes: 2, deletes: 0 });

  // The gate counted the piece and its answer got lost: asked again, it says so, and nothing is counted twice.
  const other = await w.share(5000), data = some(5000);
  w.lost = "end";
  assert.equal((await w.put(other, 0, data)).status, 204);
  assert.deepEqual(w.asked.slice(-2), ["end", "end"]);
  assert.deepEqual(await bytesOf(await w.get(other, 0)), data);
  assert.deepEqual(w.day(), { bytes: 10000, writes: 3, deletes: 0 });
  // When the piece cannot be taken out either, the answer says that the store failed.
  const third = await w.share(5000);
  w.deaf = "end";
  w.kv.delete = async () => { throw new Error("KV DELETE failed: 500 Internal Server Error"); };
  await refusal(await w.put(third, 0, some(5000)), 503, "store_refused");
});

test("other paths and methods are refused, health answers", async () => {
  const w = world();
  const share = await w.stored(5000);
  const piece = `/v1/shares/${share.id}/0`;
  for (const path of ["/", "/v1", "/v1/", "/v1/shares/", `${piece}/`, `${piece}/x`, `/${piece}`, "/v2/health", "/v1/health/x", "/v1/github/token"]) {
    await refusal(await w.call("GET", path), 404, "not_found");
  }
  for (const [method, path] of [["GET", "/v1/shares"], ["PUT", "/v1/shares"], ["GET", `/v1/shares/${share.id}`],
    ["POST", `/v1/shares/${share.id}`], ["POST", piece], ["DELETE", piece], ["PATCH", piece], ["HEAD", piece], ["POST", "/v1/health"]]) {
    const answer = await w.call(method, path);
    assert.equal(answer.status, 405, `${method} ${path}`);
    if (method !== "HEAD") assert.deepEqual(await answer.json(), { error: "bad_method" });
  }
  assert.equal(w.kv.rows.size, 1);
  await refusal(await w.call("OPTIONS", "/v1/nothing", { headers: { origin: SITE } }), 404, "not_found");
  const health = await w.call("GET", "/v1/health?x=1");
  assert.deepEqual([health.status, await health.json()], [200, { ok: true, version: "1", uploads: "on" }]);
});

// The entry is the only file that imports from the platform. Here the import gets a stand-in base class.
registerHooks({
  resolve: (specifier, context, next) => (specifier === "cloudflare:workers"
    ? { url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true }
    : next(specifier, context)),
});

// The Worker as the platform runs it: its bindings, and a context that collects what must go on.
async function platform() {
  const { default: worker, Gate } = await import("../../share/src/index.mjs");
  const waited = [], objects = new Map(), disks = new Map();
  const env = {
    VERSION: "7", UPLOADS: "on", ORIGINS: SITE, SENDER_KEY: KEY, SHARES: namespace({ get now() { return Date.now(); } }),
    // A namespace of Durable Objects: a name gives an id, an id gives a stub, and a call through a stub
    // copies what goes in and what comes out.
    GATE: {
      idFromName: (name) => ({ name }),
      get({ name }) {
        if (!objects.has(name)) {
          const disk = storage();
          disks.set(name, disk);
          objects.set(name, new Gate({ storage: { kv: disk, getAlarm: disk.getAlarm, setAlarm: disk.setAlarm } }, env));
        }
        return { ask: async (...args) => structuredClone(await objects.get(name).ask(...structuredClone(args))) };
      },
    },
  };
  const call = (method, path, { headers, ...init } = {}) => worker.fetch(new Request(`https://share.example${path}`, {
    method, ...init, headers: { "cf-connecting-ip": "203.0.113.9", ...headers },
  }), env, { waitUntil: (work) => waited.push(work) });
  return { env, waited, objects, disks, call };
}

test("the entry file loads, answers health and passes a share through the gate and the store", async () => {
  const { env, waited, objects, call } = await platform();
  assert.deepEqual(await (await call("GET", "/v1/health")).json(), { ok: true, version: "7", uploads: "on" });
  const share = await (await call("POST", "/v1/shares", { body: '{"bytes":5000}' })).json();
  const data = some(5000);
  const put = await call("PUT", `/v1/shares/${share.id}/0`, { body: data, headers: { authorization: `Bearer ${share.upload}`, "content-length": "5000" } });
  assert.equal(put.status, 204);
  assert.deepEqual(await Promise.all(waited), [null]); // the work that was to go on without the sender, ended without an error
  assert.deepEqual(await bytesOf(await call("GET", `/v1/shares/${share.id}/0`)), data);
  assert.deepEqual([...objects.keys()], ["gate"]); // one object counts for everybody
  assert.equal((await call("DELETE", `/v1/shares/${share.id}`, { headers: { authorization: `Bearer ${share.delete}` } })).status, 204);
  assert.equal((await call("GET", `/v1/shares/${share.id}/0`)).status, 404);
  // The gate reads the setting itself, and takes nothing but "on" for on.
  for (const value of [undefined, "", "ON", "true", "1", " on", "off"]) {
    env.UPLOADS = value;
    assert.deepEqual(await objects.get("gate").ask("admit", { id: "x", bytes: 5000, up: "u", del: "d" }), { error: "uploads_off" });
    assert.equal((await call("POST", "/v1/shares", { body: '{"bytes":5000}' })).status, 503);
  }
  env.UPLOADS = "on";
  assert.equal((await call("POST", "/v1/shares", { body: '{"bytes":5000}' })).status, 201);
});

test("the entry ends a piece that stalls with a timer of its own", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: START });
  const { objects, call } = await platform();
  const share = await (await call("POST", "/v1/shares", { body: '{"bytes":5000}' })).json();
  const headers = { authorization: `Bearer ${share.upload}`, "content-length": "5000" };
  const put = call("PUT", `/v1/shares/${share.id}/0`, { body: stalled(), duplex: "half", headers });
  const flying = () => Object.keys(objects.get("gate").ctx.storage.kv.get("live")?.[share.id]?.fly ?? {}).length;
  await until(() => flying() === 1);
  t.mock.timers.tick(29999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(flying(), 1);
  t.mock.timers.tick(1);
  await refusal(await put, 503, "store_refused");
  assert.equal(flying(), 0);
  t.mock.timers.tick(600000); // the timer was stopped: nothing more happens
  assert.equal((await call("PUT", `/v1/shares/${share.id}/0`, { body: some(5000), headers })).status, 204);
});

test("the entry's alarm counts a piece that nobody reported, looks for it and removes the day's senders", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: START });
  const { env, objects, disks, call } = await platform();
  const share = await (await call("POST", "/v1/shares", { body: `{"bytes":${PIECE + 5000}}` })).json();
  const gate = objects.get("gate"), disk = disks.get("gate");
  // Two pieces begin and the Worker is gone before it can tell their ends: one of them was stored.
  const { up } = disk.get(`share/${share.id}`);
  for (const [i, bytes] of [PIECE, 5000].entries()) {
    assert.equal((await gate.ask("begin", { id: share.id, i, bytes, up, by: "anna" })).try, 1);
  }
  await env.SHARES.put(`s/${share.id}/1`, some(5000), { expiration: START / 1000 + 3600, metadata: { n: 2, bytes: PIECE + 5000 } });
  assert.equal(await disk.getAlarm(), START + 5 * MINUTE);
  // The platform clears an alarm when it rings.
  const ring = async () => {
    const at = await disk.getAlarm();
    t.mock.timers.setTime(at);
    await disk.setAlarm(null);
    await gate.alarm();
    return at;
  };
  env.SHARES.broken = true; // no answer from the store: counted, and looked for again
  await ring();
  assert.equal(disk.get("day/2026-12-24").bytes, PIECE + 5000);
  env.SHARES.broken = false;
  assert.equal(await ring(), START + 10 * MINUTE);
  assert.equal(disk.get("day/2026-12-24").bytes, 5000);
  assert.equal(disk.get("lost"), undefined);
  assert.equal(await ring(), Date.UTC(2026, 11, 25));
  assert.deepEqual([...disk.rows.keys()].filter((key) => key.startsWith("sender/")), []);
  assert.equal(await disk.getAlarm(), null);
});

test("a sender is a fingerprint of the address that changes every day, and the address is not kept", async () => {
  const w = world();
  const from = (ip) => ({ "cf-connecting-ip": ip });
  const senders = () => [...w.rows.rows.keys()].filter((key) => key.startsWith("sender/"));
  const post = async (ip) => assert.equal((await w.post(5000, from(ip))).status, 201);
  await post("203.0.113.7");
  await post("203.0.113.7");
  assert.equal(senders().length, 1);
  await post("203.0.113.8");
  assert.equal(senders().length, 2);
  // An IPv6 network is one sender, however its addresses are written.
  for (const ip of ["2001:db8:1:2:aaaa::1", "2001:0DB8:0001:0002::ffff", "2001:db8:1:2:3:4:5:6"]) await post(ip);
  assert.equal(senders().length, 3);
  for (const ip of ["2001:db8:1:3::1", "2001:db8::1", "::1"]) await post(ip);
  assert.equal(senders().length, 6);
  for (const key of senders()) assert.match(key, /^sender\/2026-12-24\/[\w-]{43}$/);
  const kept = JSON.stringify([...w.rows.rows]);
  for (const part of ["203.0.113", "2001", "db8"]) assert.ok(!kept.includes(part), part);

  const first = senders()[0].split("/")[2];
  w.clock.now += 86400000;
  await post("203.0.113.7");
  assert.equal(senders().length, 1); // yesterday's are gone
  assert.notEqual(senders()[0].split("/")[2], first);
  // Another secret gives other fingerprints.
  const other = world({ SENDER_KEY: `${KEY}-other` });
  assert.equal((await other.post(5000, from("203.0.113.7"))).status, 201);
  assert.ok(![...other.rows.rows.keys()].some((key) => key.endsWith(first)));
});

test("without the secret, or without an address, nothing is taken in; deleting goes on", async () => {
  for (const value of [undefined, "", "short", KEY.slice(0, 31)]) {
    const w = world();
    const share = await w.stored(5000), open = await w.share(5000);
    w.vars.SENDER_KEY = value;
    const asked = w.asked.length;
    await refusal(await w.post(5000), 503, "uploads_off");
    await refusal(await w.put(open, 0, some(5000)), 503, "uploads_off");
    assert.equal(w.asked.length, asked);
    assert.equal((await (await w.call("GET", "/v1/health")).json()).uploads, "off");
    assert.equal((await w.remove(share)).status, 204);
    assert.equal(w.kv.rows.size, 0);
    assert.ok(w.rows.rows.has("sender/2026-12-24/unknown")); // all of these share one sender's deletes
  }
  const w = world();
  await refusal(await w.post(5000, { "cf-connecting-ip": "" }), 503, "uploads_off");
  assert.equal(w.asked.length, 0);
});

test("one address at its limit is told so, and another is served", async () => {
  const w = world();
  const anna = { "cf-connecting-ip": "203.0.113.7" };
  for (let i = 0; i < 5; i++) {
    const share = await (await w.post(5000, anna)).json();
    assert.equal((await w.put(share, 0, some(5000), anna)).status, 204);
  }
  const refused = await w.post(5000, anna);
  assert.equal(refused.headers.get("retry-after"), "3600");
  await refusal(refused, 429, "sender_full");
  await w.stored(48 * MiB);
});

test("deleting finishes also when the sender has left", async () => {
  const w = world();
  const share = await w.stored(5000);
  let remove;
  const removing = new Promise((resolve) => { remove = resolve; });
  const gone = w.kv.delete;
  w.kv.delete = async (key) => {
    await removing;
    return gone(key);
  };
  const before = w.waited.length;
  const answer = w.remove(share);
  await until(() => w.waited.length === before + 1); // the platform is told to let the work end
  remove();
  assert.equal(await w.waited.at(-1), null);
  assert.equal(w.kv.rows.size, 0);
  assert.ok(!w.rows.rows.has(`share/${share.id}`));
  assert.equal((await answer).status, 204);
});

test("the README names what is stored, the limits, the pinned tool and how to switch uploads off", () => {
  const readme = readFileSync(new URL("README.md", folder), "utf8");
  for (const fact of ["7 days", "48 MiB", "8 MiB", "100 MiB", "800 pieces", "500 pieces", "12 pieces", "30 minutes", "30 seconds", 'UPLOADS = "off"',
    "SENDER_KEY", "5 shares", "10 shares", "50 MiB", "3 pieces", "30 requests", "60 pieces"]) {
    assert.ok(readme.includes(fact), fact);
  }
  const pinned = [...readme.matchAll(/wrangler(?!\.toml)(@[^\s`]*)?/g)];
  assert.ok(pinned.length > 3 && pinned.every(([, version]) => /^@\d+\.\d+\.\d+$/.test(version ?? "")), "every command names one exact version");
  assert.equal(new Set(pinned.map(([, version]) => version)).size, 1);
});
