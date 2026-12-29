// The limits of the share service, tested on the rules alone: no network, no platform.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, wake, LEAST, MOST, PIECE } from "../../share/src/gate.mjs";

const MiB = 1048576, SECOND = 1000, MINUTE = 60000, DAY = 86400000;
const NOON = Date.UTC(2026, 11, 24, 12);
const date = (ms) => new Date(ms).toISOString().slice(0, 10);

// The key-value methods of a Durable Object with SQLite storage, as their documentation describes them
// (developers.cloudflare.com/durable-objects/api/sqlite-storage-api, "Synchronous KV API").
function storage() {
  const rows = new Map();
  const kv = {
    rows, writes: 0, lists: 0,
    // get: "Retrieves the value associated with the given key." A missing key gives undefined.
    get: (key) => structuredClone(rows.get(key)),
    // put: the value "can be any type supported by the structured clone algorithm".
    put(key, value) { kv.writes += 1; rows.set(key, structuredClone(value)); },
    // delete: true if the key existed, false if not.
    delete(key) { kv.writes += 1; return rows.delete(key); },
    // list: "Returns all keys and values associated with the current Durable Object in ascending sorted order".
    list({ prefix = "" } = {}) {
      kv.lists += 1;
      return [...rows].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map((row) => structuredClone(row));
    },
  };
  return kv;
}

function gate(on = true) {
  const kv = storage();
  const g = { kv, now: NOON, made: 0, sizes: new Map() };
  const answer = ({ error, retry }) => ({ error, retry });
  g.ask = (rule, args) => decide(kv, on, rule, args, g.now);
  // Unless a test names the sender, every share, piece and delete has its own.
  g.admit = (bytes, by = `asks-${g.made}`) => {
    const id = `share${g.made++}`;
    g.sizes.set(id, bytes);
    return { id, ...g.ask("admit", { id, bytes, up: `up-${id}`, del: `del-${id}`, by }) };
  };
  g.size = (id, i) => Math.min(PIECE, g.sizes.get(id) - i * PIECE);
  g.begin = (id, i, bytes = g.size(id, i), by = `sends-${id}-${i}`) => g.ask("begin", { id, i, bytes, up: `up-${id}`, by });
  g.end = (id, i, attempt, stored = true, by = `sends-${id}-${i}`) => g.ask("end", { id, i, try: attempt, bytes: g.size(id, i), stored, by });
  g.store = (id, i, by) => {
    const begun = g.begin(id, i, undefined, by);
    assert.equal(begun.error, undefined);
    assert.deepEqual(g.end(id, i, begun.try, true, by), {});
  };
  // A piece that is handed to the store and breaks off.
  g.fail = (id, i) => {
    const begun = g.begin(id, i);
    assert.equal(begun.error, undefined);
    assert.deepEqual(g.end(id, i, begun.try, false), {});
  };
  // A whole share, stored piece by piece.
  g.share = (bytes, by) => {
    const share = g.admit(bytes, by);
    assert.equal(share.error, undefined);
    for (let i = 0; i < share.pieces; i++) g.store(share.id, i, by);
    return share;
  };
  g.day = (ms = g.now) => kv.get(`day/${date(ms)}`) ?? { bytes: 0, writes: 0, deletes: 0 };
  g.deletes = 0;
  g.refused = (bytes, by) => answer(g.admit(bytes, by));
  g.close = (id, by = `deletes-${g.deletes++}`) => g.ask("close", { id, del: `del-${id}`, by });
  g.forget = (id) => g.ask("forget", { id, del: `del-${id}` });
  g.unchanged = (refused) => {
    const rows = structuredClone([...kv.rows]), writes = kv.writes;
    const answer = refused();
    assert.deepEqual([...kv.rows], rows);
    assert.equal(kv.writes, writes);
    return answer;
  };
  return g;
}

test("uploads that are not switched on are refused, deleting still works", () => {
  const on = gate();
  const share = on.admit(LEAST);
  const off = gate(false);
  off.sizes = on.sizes;
  for (const [key, value] of on.kv.rows) off.kv.put(key, value);
  assert.equal(off.unchanged(() => off.admit(LEAST)).error, "uploads_off");
  assert.deepEqual(off.unchanged(() => off.begin(share.id, 0)), { error: "uploads_off" });
  assert.deepEqual(off.close(share.id), { pieces: [] });
});

test("a share has one piece for every 8 MiB and at most six", () => {
  const g = gate();
  assert.equal(PIECE, 8 * MiB);
  assert.equal(MOST, 48 * MiB);
  assert.equal(g.admit(LEAST).pieces, 1);
  assert.equal(g.admit(PIECE).pieces, 1);
  assert.equal(g.admit(PIECE + 1).pieces, 2);
  assert.equal(g.admit(20 * MiB).pieces, 3);
  assert.equal(g.admit(MOST).pieces, 6);
  for (const bytes of [LEAST - 1, MOST + 1, 0, -5, 5000.5, "5000", NaN, Infinity, null, undefined]) {
    assert.equal(g.unchanged(() => g.admit(bytes)).error, "bad_request", String(bytes));
  }
});

test("room that is only asked for is not held and is charged to nobody", () => {
  const g = gate();
  const asked = [g.admit(MOST), g.admit(MOST), g.admit(MOST), g.admit(MOST)];
  assert.ok(asked.every((share) => share.error === undefined && share.pieces === 6));
  assert.deepEqual(g.day(), { bytes: 0, writes: 0, deletes: 0 });
  assert.deepEqual(g.kv.get("live"), {});
  // What is on its way does count: the room is given when a piece begins, to those who come first.
  for (const share of asked.slice(0, 2)) for (let i = 0; i < 6; i++) assert.equal(g.begin(share.id, i).try, 1);
  const refused = g.unchanged(() => g.admit(4 * MiB + 1));
  assert.deepEqual([refused.error, refused.retry], ["day_full", 60]); // it may come back before midnight
  assert.equal(g.admit(4 * MiB).error, undefined);
});

test("a piece that is stored keeps room for as much again of its share for 3 minutes", () => {
  const g = gate();
  const moving = g.admit(MOST);
  g.store(moving.id, 0); // 8 MiB are stored and 8 are held
  const other = g.admit(MOST);
  for (let i = 0; i < 6; i++) assert.equal(g.begin(other.id, i).try, 1); // 48 MiB on their way
  assert.equal(g.admit(36 * MiB + 1).error, "day_full");
  g.now += 3 * MINUTE - 1;
  assert.equal(g.admit(36 * MiB + 1).error, "day_full");
  g.now += 1; // 3 minutes after the piece was stored: only the pieces on their way count
  assert.equal(g.admit(44 * MiB).error, undefined);

  // What is held is in step with what is stored: never more than that, nor than what is left.
  const step = gate();
  const share = step.admit(MOST), tail = step.admit(5 * PIECE + LEAST);
  const held = (id) => step.kv.get("live")[id].left;
  for (const [i, left] of [PIECE, 2 * PIECE, 3 * PIECE, 2 * PIECE, PIECE].entries()) {
    step.store(share.id, i);
    assert.equal(held(share.id), left);
  }
  step.store(tail.id, 5); // a few bytes of a large share hold a few bytes
  assert.equal(held(tail.id), LEAST);

  // When the day has no room for that, the stored piece holds nothing.
  const late = gate();
  late.share(MOST);
  const [first, second] = [late.admit(MOST), late.admit(MOST)];
  late.store(first.id, 0); // 56 MiB stored, 8 held
  for (let i = 0; i < 3; i++) late.store(second.id, i); // 80 stored: there is no room for 24 more
  assert.equal(late.admit(12 * MiB + 1).error, "day_full"); // 80 stored and 8 held
  assert.equal(late.admit(12 * MiB).error, undefined);
});

test("pieces that are begun and bring no bytes hold nothing, however often they are repeated", () => {
  const g = gate();
  const idle = [g.admit(MOST), g.admit(MOST), g.admit(4 * MiB)];
  let admitted = g.admit(MiB).error ? 0 : 1, rounds = 0;
  for (let second = 50; second <= 29 * 60; second += 10) {
    g.now = NOON + second * SECOND;
    if (second % 170 === 50) {
      for (const share of idle) {
        const i = Math.floor(rounds / 3) % share.pieces, begun = g.begin(share.id, i);
        if (!begun.error) g.end(share.id, i, begun.try, false); // the body breaks off at once
      }
      rounds += 1;
    }
    if (second % 300 === 60) admitted += g.admit(MiB).error ? 0 : 1; // somebody else asks every 5 minutes
  }
  assert.equal(rounds, 10);
  assert.equal(admitted, 7); // nobody was kept out at any time
  assert.deepEqual(g.day(), { bytes: 0, writes: 23, deletes: 0 }); // ten for each large share, three for the small one

  // A piece on its way takes room for itself, not for the rest of its share.
  const [share, other] = [g.admit(MOST), g.admit(MOST)];
  assert.equal(g.begin(share.id, 0).try, 1);
  for (let i = 0; i < 6; i++) assert.equal(g.begin(other.id, i).try, 1);
  assert.equal(g.admit(44 * MiB + 1).error, "day_full"); // 56 MiB are on their way
  assert.equal(g.admit(44 * MiB).error, undefined);
});

test("a share whose hold ended needs room for a piece when the piece begins", () => {
  const g = gate();
  const slow = g.admit(3 * PIECE);
  g.store(slow.id, 0);
  g.now += 3 * MINUTE; // silence: its hold is gone
  const a = g.admit(MOST);
  for (let i = 0; i < 3; i++) g.store(a.id, i);
  g.share(37 * MiB); // 69 MiB are stored and 24 are held for the one that moved
  const refused = g.unchanged(() => g.begin(slow.id, 1));
  assert.deepEqual([refused.error, refused.retry], ["day_full", 60]);
  assert.equal(g.begin(a.id, 3).try, 1);
  g.now += 3 * MINUTE; // the hold ends too
  const begun = g.begin(slow.id, 1);
  assert.equal(begun.try, 1);
  g.end(slow.id, 1, begun.try);
  // The stored piece holds room again: 77 MiB are stored, 8 are on their way and 8 are held.
  assert.equal(g.admit(7 * MiB + 1).error, "day_full");
  assert.equal(g.admit(7 * MiB).error, undefined);
  g.end(a.id, 3, 1);
  assert.equal(g.begin(slow.id, 2).try, 1);
  assert.deepEqual(g.day(), { bytes: 85 * MiB, writes: 12, deletes: 0 });
});

test("bytes are charged to the day in which they were stored, a write to the day in which it began", () => {
  const g = gate();
  g.now = Date.UTC(2026, 11, 24, 23, 59, 30);
  const share = g.admit(PIECE + LEAST);
  const first = g.begin(share.id, 0);
  assert.deepEqual(g.day(), { bytes: 0, writes: 1, deletes: 0 });
  g.now += MINUTE;
  g.end(share.id, 0, first.try);
  assert.deepEqual(g.day(g.now - DAY), { bytes: 0, writes: 1, deletes: 0 });
  assert.deepEqual(g.day(), { bytes: PIECE, writes: 0, deletes: 0 });
  g.store(share.id, 1);
  assert.deepEqual(g.day(), { bytes: PIECE + LEAST, writes: 1, deletes: 0 });
});

test("100 MiB stored in a day is the end of that day and midnight UTC opens the next", () => {
  const g = gate();
  g.share(MOST);
  // Stored and held together never pass 100 MiB.
  const half = g.admit(MOST);
  g.store(half.id, 0);
  assert.equal(g.admit(36 * MiB + 1).error, "day_full");
  for (let i = 1; i < 6; i++) g.store(half.id, i);
  g.share(4 * MiB);
  assert.deepEqual(g.day(), { bytes: 100 * MiB, writes: 13, deletes: 0 });
  const refused = g.unchanged(() => g.admit(LEAST));
  assert.deepEqual([refused.error, refused.retry], ["day_full", 12 * 3600]); // until midnight UTC
  g.now = Date.UTC(2026, 11, 25) - 1;
  assert.equal(g.admit(LEAST).error, "day_full");
  g.now += 2; // one millisecond after midnight
  assert.equal(g.admit(LEAST).error, undefined);
});

test("800 pieces are handed to the store in a day, stored or not, and the 801st is not begun", () => {
  const g = gate();
  for (let i = 0; i < 400; i++) g.share(LEAST);
  for (let i = 0; i < 133; i++) {
    const broken = g.admit(LEAST);
    for (let attempt = 0; attempt < 3; attempt++) g.fail(broken.id, 0);
  }
  assert.deepEqual(g.day(), { bytes: 400 * LEAST, writes: 799, deletes: 0 });
  const refused = g.unchanged(() => g.admit(2 * PIECE)); // it would be writes 800 and 801
  assert.deepEqual([refused.error, refused.retry], ["day_full", 12 * 3600]);
  const last = g.admit(LEAST), late = g.admit(LEAST); // both were promised the one write that is left
  g.store(last.id, 0);
  assert.equal(g.day().writes, 800);
  const begun = g.unchanged(() => g.begin(late.id, 0));
  assert.deepEqual([begun.error, begun.retry], ["day_full", 12 * 3600]);
  assert.equal(g.admit(LEAST).error, "day_full");
});

test("a piece begins only for the right share, token, index and length, and within 30 minutes", () => {
  const g = gate();
  const share = g.admit(PIECE + LEAST);
  const refusals = [
    [() => g.begin("share9", 0, PIECE), "too_late"], // an unknown share
    [() => g.ask("begin", { id: share.id, i: 0, bytes: PIECE, up: "up-other" }), "bad_token"],
    [() => g.ask("begin", { id: share.id, i: 7, bytes: 1, up: "up-other" }), "bad_token"], // the token is checked first
    [() => g.begin(share.id, 2, LEAST), "bad_index"],
    [() => g.begin(share.id, -1, PIECE), "bad_index"],
    [() => g.begin(share.id, 0.5, PIECE), "bad_index"],
    [() => g.begin(share.id, "0", PIECE), "bad_index"],
    [() => g.begin(share.id, 0, PIECE - 1), "bad_length"],
    [() => g.begin(share.id, 0, LEAST), "bad_length"],
    [() => g.begin(share.id, 1, PIECE), "bad_length"],
    [() => g.begin(share.id, 1, -1), "bad_length"],
  ];
  for (const [refused, error] of refusals) assert.equal(g.unchanged(refused).error, error);
  assert.deepEqual(g.begin(share.id, 1), { try: 1, pieces: 2, bytes: PIECE + LEAST });
  g.now += 30 * MINUTE;
  assert.equal(g.begin(share.id, 0).try, 1);
  g.now += 1;
  assert.equal(g.unchanged(() => g.begin(share.id, 0)).error, "too_late");
});

test("a piece begins three times at most, whatever went wrong, and a stored piece never again", () => {
  const g = gate();
  const share = g.admit(2 * PIECE);
  for (const attempt of [1, 2, 3]) {
    const begun = g.begin(share.id, 0);
    assert.equal(begun.try, attempt);
    g.end(share.id, 0, begun.try, false);
  }
  assert.equal(g.unchanged(() => g.begin(share.id, 0)).error, "attempts");
  assert.deepEqual(g.day(), { bytes: 0, writes: 3, deletes: 0 }); // nothing is charged for a piece that was not stored
  g.store(share.id, 1);
  assert.equal(g.unchanged(() => g.begin(share.id, 1)).error, "stored");
  assert.deepEqual(g.day(), { bytes: PIECE, writes: 4, deletes: 0 });
});

test("twelve pieces are in flight at most, and one piece only once at a time", () => {
  const g = gate();
  const shares = [g.admit(MOST), g.admit(MOST)];
  const begun = shares.flatMap((share) => [0, 1, 2, 3, 4, 5].map((i) => [share.id, i, g.begin(share.id, i)]));
  assert.ok(begun.every(([, , answer]) => answer.try === 1));
  g.now += 2 * MINUTE; // the twelve pieces take 96 MiB, a small share fits beside them
  const late = g.admit(LEAST);
  assert.equal(late.error, undefined);
  assert.deepEqual(g.unchanged(() => g.begin(late.id, 0)), { error: "busy", retry: 10 });
  const [id, i, first] = begun[0];
  g.end(id, i, first.try, false);
  const again = g.begin(id, i);
  assert.equal(again.try, 2);
  assert.deepEqual(g.unchanged(() => g.begin(id, i)), { error: "busy", retry: 10 }); // already in flight
  g.end(id, i, again.try);
  assert.equal(g.begin(late.id, 0).try, 1);
  assert.equal(g.day().writes, 14); // a refused begin is no write
});

test("a piece whose end never comes is given up after 5 minutes and counted", () => {
  const g = gate();
  const big = [g.admit(MOST), g.admit(MOST)];
  const stalled = big.flatMap((share) => [0, 1, 2, 3, 4, 5].map((i) => [share.id, i, g.begin(share.id, i).try]));
  const next = g.admit(MiB);
  assert.equal(g.begin(next.id, 0).error, "busy");
  assert.equal(g.admit(4 * MiB + 1).error, "day_full"); // 96 MiB are on their way
  g.now = NOON + 5 * MINUTE - 1;
  assert.equal(g.begin(next.id, 0).error, "busy");
  g.now += 1;
  const begun = g.begin(next.id, 0);
  assert.equal(begun.try, 1);
  assert.equal(g.admit(3 * MiB + 1).error, "day_full"); // the 96 MiB may be in the store
  assert.deepEqual(g.day(), { bytes: 96 * MiB, writes: 13, deletes: 0 });

  // An end that comes after all: what was stored is not counted twice, what was not is given back.
  const [stored, broken] = stalled;
  assert.deepEqual(g.end(stored[0], stored[1], stored[2], true), {});
  assert.deepEqual(g.end(broken[0], broken[1], broken[2], false), {});
  assert.deepEqual(g.day(), { bytes: 88 * MiB, writes: 13, deletes: 0 });
  assert.equal(g.begin(stored[0], stored[1]).error, "stored");
  g.unchanged(() => g.end(stored[0], stored[1], stored[2], true)); // told twice: counted once
  // The late end of an old attempt is not taken for the end of a new one.
  const second = g.begin(broken[0], broken[1]);
  assert.equal(second.try, 2);
  g.unchanged(() => g.end(broken[0], broken[1], broken[2], false));
  assert.deepEqual(g.begin(broken[0], broken[1]), { error: "busy", retry: 10 });
  g.end(broken[0], broken[1], second.try, true);
  g.end(next.id, 0, begun.try, true);
  assert.deepEqual(g.day(), { bytes: 97 * MiB, writes: 14, deletes: 0 });
});

test("a counted piece is looked for in the store and given back if it is not there", () => {
  const g = gate();
  const share = g.admit(3 * PIECE, "anna");
  for (let i = 0; i < 3; i++) g.begin(share.id, i, undefined, "anna");
  assert.equal(wake(g.kv), NOON + 5 * MINUTE);
  g.now += 5 * MINUTE;
  const look = [0, 1, 2].map((i) => ({ id: share.id, i }));
  assert.deepEqual(g.ask("tick"), { look });
  const used = () => g.kv.get(`sender/${date(NOON)}/anna`).bytes;
  assert.deepEqual([g.day().bytes, used()], [3 * PIECE, 3 * PIECE]);
  // No answer from the store: looked for again 5 minutes later, and not before.
  assert.equal(wake(g.kv), g.now + 5 * MINUTE);
  assert.deepEqual(g.ask("tick"), { look: [] });
  g.now += 5 * MINUTE;
  assert.deepEqual(g.ask("tick"), { look });

  g.ask("looked", { ...look[0], stored: true });
  g.ask("looked", { ...look[1], stored: false });
  assert.deepEqual([g.day().bytes, used()], [2 * PIECE, 2 * PIECE]);
  g.unchanged(() => g.ask("looked", { ...look[1], stored: false })); // given back once
  g.unchanged(() => g.end(share.id, 0, 1, true, "anna")); // the store has spoken for this one
  assert.equal(g.begin(share.id, 0).error, "stored");
  g.end(share.id, 1, 1, true, "anna"); // it landed after all
  assert.deepEqual([g.day().bytes, used()], [3 * PIECE, 3 * PIECE]);

  // A new try of a counted piece needs no room again, and counts it once however it ends.
  assert.equal(g.begin(share.id, 2, undefined, "anna").try, 2);
  g.end(share.id, 2, 2, false, "anna");
  assert.deepEqual([g.day().bytes, used()], [3 * PIECE, 3 * PIECE]); // the first try may have stored it
  assert.equal(g.begin(share.id, 2, undefined, "anna").try, 3);
  g.end(share.id, 2, 3, true, "anna");
  assert.deepEqual([g.day().bytes, used()], [3 * PIECE, 3 * PIECE]);
  assert.equal(g.kv.get("lost"), undefined);

  // What a deleted share had is not given back: the delete has removed it.
  const gone = g.admit(PIECE);
  g.begin(gone.id, 0);
  g.now += 5 * MINUTE;
  g.close(gone.id);
  g.ask("looked", { id: gone.id, i: 0, stored: false });
  assert.equal(g.day().bytes, 4 * PIECE);
  assert.equal(g.kv.get("lost"), undefined);
});

test("a sender begins 5 shares in an hour and 10 in a day, and others are not touched", () => {
  const g = gate();
  const promised = g.admit(LEAST, "anna"), later = g.admit(LEAST, "anna");
  for (let i = 0; i < 4; i++) g.share(LEAST, "anna");
  g.store(promised.id, 0, "anna"); // the fifth share that begins
  assert.deepEqual(g.unchanged(() => g.refused(LEAST, "anna")), { error: "sender_full", retry: 3600 });
  assert.deepEqual(g.unchanged(() => g.begin(later.id, 0, undefined, "anna")), { error: "sender_full", retry: 3600 });
  g.share(LEAST, "ben");
  g.now += 3600 * SECOND - 1;
  assert.equal(g.admit(LEAST, "anna").retry, 1);
  g.now += 1;
  for (let i = 0; i < 5; i++) g.share(LEAST, "anna");
  g.now += 3600 * SECOND;
  assert.deepEqual(g.unchanged(() => g.refused(LEAST, "anna")), { error: "sender_full", retry: 10 * 3600 }); // until midnight UTC
  g.share(LEAST, "ben");
  // A share that has begun goes on: its other pieces and its other tries are no new share.
  const two = gate();
  const share = two.admit(2 * PIECE, "anna");
  two.fail(share.id, 0);
  for (let i = 0; i < 4; i++) two.share(LEAST, "anna");
  two.store(share.id, 0, "anna");
  two.fail(share.id, 1);
  two.store(share.id, 1, "anna");
  assert.equal(two.kv.get(`sender/${date(NOON)}/sends-share0-0`).starts.length, 1);
});

test("a sender stores 50 MiB in a day, and the others keep the other 50", () => {
  const g = gate();
  g.share(MOST, "anna");
  g.share(2 * MiB, "anna"); // 50 MiB, and nothing was refused below that
  assert.deepEqual(g.unchanged(() => g.refused(LEAST, "anna")), { error: "sender_full", retry: 12 * 3600 });
  g.share(MOST, "ben");
  assert.equal(g.day().bytes, 98 * MiB);

  // What is on its way and what is held counts for its sender, so nobody can fill the day with room.
  const h = gate();
  const one = h.admit(MOST, "anna"), two = h.admit(MOST, "anna");
  for (let i = 0; i < 3; i++) h.store(one.id, i, "anna"); // 24 MiB stored, 24 held
  assert.deepEqual(h.unchanged(() => h.begin(two.id, 0, undefined, "anna")), { error: "sender_full", retry: 60 });
  assert.deepEqual(h.unchanged(() => h.refused(2 * MiB + 1, "anna")), { error: "sender_full", retry: 60 });
  h.share(2 * MiB, "anna");
  h.share(MOST, "ben"); // while anna holds what she may
  for (let i = 3; i < 6; i++) h.store(one.id, i, "anna");
  assert.equal(h.kv.get(`sender/${date(NOON)}/anna`).bytes, 50 * MiB);
});

test("a sender has 3 pieces on their way at one time", () => {
  const g = gate();
  const share = g.admit(MOST, "anna"), other = g.admit(PIECE, "anna");
  for (let i = 0; i < 3; i++) assert.equal(g.begin(share.id, i, undefined, "anna").try, 1);
  assert.deepEqual(g.unchanged(() => g.begin(other.id, 0, undefined, "anna")), { error: "busy", retry: 10 });
  const ben = g.admit(3 * PIECE, "ben");
  for (let i = 0; i < 3; i++) assert.equal(g.begin(ben.id, i, undefined, "ben").try, 1);
  g.end(share.id, 0, 1, true, "anna");
  assert.equal(g.begin(other.id, 0, undefined, "anna").try, 1);
});

test("a sender is let in 30 times a day when asking for room", () => {
  const g = gate();
  for (let i = 0; i < 30; i++) assert.equal(g.admit(LEAST, "anna").error, undefined);
  assert.deepEqual(g.unchanged(() => g.refused(LEAST, "anna")), { error: "sender_full", retry: 12 * 3600 });
  assert.equal(g.admit(LEAST, "ben").error, undefined);
});

test("a sender removes 60 pieces from the store in a day", () => {
  const g = gate();
  const six = g.share(5 * PIECE + LEAST), one = g.share(LEAST);
  for (let i = 0; i < 10; i++) assert.equal(g.close(six.id, "anna").pieces.length, 6); // asked again and again
  assert.deepEqual(g.unchanged(() => g.close(one.id, "anna")), { error: "sender_full", retry: 12 * 3600 });
  assert.deepEqual(g.close(g.admit(LEAST).id, "anna"), { pieces: [] });
  assert.deepEqual(g.close(one.id, "ben"), { pieces: [0] });
  assert.equal(g.day().deletes, 61);
});

test("the records of a day's senders are removed the next day, also when nobody calls", () => {
  const g = gate();
  assert.equal(wake(g.kv), null);
  g.share(LEAST, "anna");
  g.now += 4 * MINUTE; // the hold of nothing is gone with the share stored
  assert.equal(wake(g.kv), Date.UTC(2026, 11, 25));
  g.now = wake(g.kv);
  assert.deepEqual(g.ask("tick"), { look: [] });
  assert.ok(![...g.kv.rows.keys()].some((key) => key.startsWith("sender/")));
  assert.equal(wake(g.kv), null);
  // A piece that ends or is given up after midnight leaves no fingerprint of the day before.
  g.now = Date.UTC(2026, 11, 25, 23, 59);
  const across = g.admit(LEAST, "cleo"), begun = g.begin(across.id, 0, undefined, "cleo");
  const share = g.admit(PIECE, "ben");
  g.begin(share.id, 0, undefined, "ben");
  g.now = Date.UTC(2026, 11, 26);
  g.ask("tick");
  g.end(across.id, 0, begun.try, true, "cleo");
  assert.equal(g.day().bytes, LEAST);
  g.now += 4 * MINUTE;
  assert.deepEqual(g.ask("tick"), { look: [{ id: share.id, i: 0 }] });
  const kept = JSON.stringify([...g.kv.rows]);
  assert.ok(!kept.includes("ben") && !kept.includes("cleo"), kept);
});

test("a refused call leaves the storage of the gate unchanged", () => {
  const g = gate();
  const full = g.share(MOST);
  const open = g.admit(MOST);
  const flying = g.begin(open.id, 0);
  assert.equal(g.unchanged(() => g.admit(MOST)).error, "day_full");
  const spare = g.admit(LEAST);
  g.now += 6 * MINUTE; // a piece to give up and an ended hold wait to be written down
  const refused = () => [
    g.admit(MOST + 1), g.begin("nobody", 0, PIECE),
    g.ask("begin", { id: open.id, i: 1, bytes: PIECE, up: "wrong" }), g.begin(open.id, 6, PIECE),
    g.begin(open.id, 1, PIECE + 1), g.begin(full.id, 0),
    g.ask("close", { id: open.id, del: "wrong" }), g.close("nobody"),
    g.forget(open.id), g.ask("forget", { id: "nobody", del: "x" }),
    g.ask("burn", {}), g.ask("constructor", {}),
  ];
  for (const moment of [g.now, g.now + DAY, g.now + 40 * DAY]) {
    g.now = moment; // also as the first call of a new day
    for (const answer of g.unchanged(refused)) assert.equal(typeof answer.error, "string");
  }
  assert.equal(flying.try, 1);
  assert.equal(spare.error, undefined);
});

test("deleting: the token is checked, no piece begins any more, and only what may be in the store is removed", () => {
  const g = gate();
  g.share(MOST);
  const share = g.admit(3 * PIECE);
  g.store(share.id, 0);
  g.fail(share.id, 2);
  const begun = g.begin(share.id, 1);
  assert.equal(g.unchanged(() => g.ask("close", { id: share.id, del: "del-other" })).error, "bad_token");
  assert.equal(g.close("nobody").error, "not_there");
  assert.deepEqual(g.unchanged(() => g.close(share.id)), { error: "busy", retry: 10 }); // a piece is on its way into the store
  assert.equal(g.admit(44 * MiB).error, "day_full"); // 56 MiB are stored and 16 held
  assert.equal(g.forget(share.id).error, "not_there"); // not before the first call
  g.end(share.id, 1, begun.try, false);
  assert.deepEqual(g.close(share.id), { pieces: [0] }); // the two pieces that broke off are not in the store
  assert.equal(g.begin(share.id, 1).error, "too_late");
  assert.equal(g.admit(44 * MiB).error, undefined); // its hold is gone: 56 MiB are stored and nothing is held
  assert.deepEqual(g.close(share.id), { pieces: [0] }); // the same token works again
  assert.equal(g.ask("forget", { id: share.id, del: "del-other" }).error, "not_there");
  assert.ok(g.kv.rows.has(`share/${share.id}`));
  assert.deepEqual(g.forget(share.id), {});
  assert.ok(!g.kv.rows.has(`share/${share.id}`));
  assert.equal(g.close(share.id).error, "not_there");
  assert.deepEqual(g.day(), { bytes: MOST + PIECE, writes: 9, deletes: 2 }); // the room is not given back to the day

  // Nothing was stored: nothing is asked of the store.
  g.now += DAY;
  const empty = g.admit(MOST);
  assert.deepEqual(g.close(empty.id), { pieces: [] });
  assert.equal(g.day().deletes, 0);
  // A piece whose end never came may be in the store: it is removed too.
  const unsure = g.admit(2 * PIECE);
  g.begin(unsure.id, 1);
  g.now += 5 * MINUTE;
  assert.deepEqual(g.close(unsure.id), { pieces: [1] });
});

test("a piece that ends after its share was deleted is charged and has to be removed again", () => {
  const g = gate();
  const share = g.admit(2 * PIECE);
  const [first, second] = [g.begin(share.id, 0), g.begin(share.id, 1)];
  g.now += 5 * MINUTE; // both are given up; whoever stores them is still at work
  assert.deepEqual(g.close(share.id), { pieces: [0, 1] });
  assert.deepEqual(g.end(share.id, 0, first.try, true), { error: "too_late" });
  assert.deepEqual(g.day(), { bytes: 2 * PIECE, writes: 2, deletes: 3 }); // both were counted when given up
  assert.deepEqual(g.unchanged(() => g.end(share.id, 0, first.try, true)), { error: "too_late" }); // told twice
  assert.deepEqual(g.forget(share.id), {});
  assert.deepEqual(g.end(share.id, 1, second.try, true), { error: "too_late" }); // the gate knows the share no more
  assert.deepEqual(g.day(), { bytes: 2 * PIECE, writes: 2, deletes: 4 });
  assert.deepEqual(g.end(share.id, 1, second.try, false), {});
});

test("500 pieces are removed from the store in a day, and no more", () => {
  const g = gate();
  const one = g.share(LEAST), six = g.share(5 * PIECE + LEAST);
  for (let i = 0; i < 82; i++) assert.deepEqual(g.close(six.id), { pieces: [0, 1, 2, 3, 4, 5] }); // asked again and again
  assert.equal(g.day().deletes, 492);
  for (let i = 0; i < 8; i++) assert.deepEqual(g.close(one.id), { pieces: [0] });
  assert.equal(g.day().deletes, 500);
  const refused = g.unchanged(() => g.close(one.id));
  assert.deepEqual([refused.error, refused.retry], ["day_full", 12 * 3600]);
  assert.equal(g.unchanged(() => g.close(six.id)).error, "day_full");
  assert.deepEqual(g.close(g.admit(LEAST).id), { pieces: [] }); // a share with nothing in the store needs none
  g.now += 12 * 3600 * SECOND;
  assert.deepEqual(g.close(one.id), { pieces: [0] });
  assert.deepEqual(g.day(), { bytes: 0, writes: 0, deletes: 1 });
});

test("old records go at the first call of a new day: after 8 days, or after 30 minutes with nothing stored", () => {
  const g = gate();
  const old = g.share(LEAST), empty = g.admit(LEAST), broken = g.admit(LEAST), unsure = g.admit(LEAST);
  g.fail(broken.id, 0);
  g.begin(unsure.id, 0); // its end never comes
  assert.equal(g.kv.lists, 3);
  g.now += DAY;
  const younger = g.share(LEAST);
  assert.ok(!g.kv.rows.has(`share/${empty.id}`) && !g.kv.rows.has(`share/${broken.id}`));
  assert.ok(g.kv.rows.has(`share/${unsure.id}`)); // its piece may be in the store, so it can still be deleted
  assert.equal(g.kv.lists, 6); // looked through once a day, not at every call
  g.now = NOON + 8 * DAY + 1;
  assert.equal(g.unchanged(() => g.admit(MOST + 1)).error, "bad_request"); // a refused call removes nothing either
  assert.equal(g.admit(LEAST).error, undefined);
  assert.ok(!g.kv.rows.has(`share/${old.id}`) && !g.kv.rows.has(`share/${unsure.id}`));
  assert.ok(g.kv.rows.has(`share/${younger.id}`));
  assert.ok(g.kv.rows.has(`day/${date(NOON)}`)); // 8 days old, not older
  g.now += DAY;
  assert.deepEqual(g.close(younger.id), { pieces: [0] }); // deleting is a call too
  assert.ok(!g.kv.rows.has(`day/${date(NOON)}`));
  assert.ok(g.kv.rows.has(`day/${date(NOON + DAY)}`));
  assert.equal(g.kv.get("swept"), date(g.now));
});

test("the gate keeps the hashes it is given and nothing else about a share", () => {
  const g = gate();
  const share = g.admit(LEAST, "anna");
  g.store(share.id, 0, "anna");
  assert.deepEqual(Object.keys(g.kv.get(`share/${share.id}`)).sort(), ["at", "bytes", "del", "open", "stored", "tries", "up"]);
  assert.deepEqual([...g.kv.rows.keys()].sort(), [`day/${date(NOON)}`, "live", `sender/${date(NOON)}/anna`, `share/${share.id}`, "swept"]);
  assert.deepEqual(g.kv.get(`sender/${date(NOON)}/anna`), { bytes: LEAST, deletes: 0, asks: 1, starts: [NOON] });
  assert.deepEqual(g.kv.get("live"), {}); // nothing is held and nothing is in flight
});

// Many senders at once, in any order, with a model of what is in the store. Who stores a piece gives up
// after 4 minutes, as the service does. Whatever happens, the store holds no more than the gate has charged.
function crowd(seed, sizes, steps, [admits, begins, ends, closes], recent, senders) {
  const random = (below) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
  const g = gate();
  g.now = Date.UTC(2026, 11, 24, 20);
  const shares = [], flights = [], store = new Set(), days = new Map();
  const seen = { refusedWrites: 0, flying: 0, left: 0, days, most: {} };
  const today = () => days.get(date(g.now)) ?? days.set(date(g.now), { bytes: 0, writes: 0, deletes: 0 }).get(date(g.now));
  const finish = (flight, stored) => {
    const answer = g.end(flight.id, flight.i, flight.try, stored, flight.by);
    if (stored) today().bytes += flight.bytes;
    if (stored && !answer.error) store.add(`${flight.id}/${flight.i}`);
    if (stored && answer.error) today().deletes += 1; // stored and removed again
  };
  for (let step = 0; step < steps; step++) {
    const before = g.kv.writes, dice = random(100);
    let answer = {};
    if (dice < admits) {
      const bytes = sizes[random(sizes.length)];
      const by = senders && `sender${random(senders)}`;
      answer = g.admit(bytes, by);
      if (!answer.error) shares.push({ id: answer.id, bytes, pieces: answer.pieces, by });
    } else if (dice < begins && shares.length) {
      const share = shares[shares.length - 1 - random(Math.min(shares.length, recent))];
      const i = random(share.pieces);
      answer = g.begin(share.id, i, undefined, share.by);
      if (!answer.error) flights.push({ id: share.id, i, bytes: g.size(share.id, i), try: answer.try, at: g.now, by: share.by });
      if (!answer.error) today().writes += 1;
    } else if (dice < ends && flights.length) {
      finish(flights.splice(random(flights.length), 1)[0], random(10) < 8);
    } else if (dice < closes && shares.length) {
      const [share] = shares.splice(random(shares.length), 1);
      answer = g.close(share.id, share.by);
      if (answer.error) shares.push(share);
      for (const i of answer.pieces ?? []) store.delete(`${share.id}/${i}`);
      today().deletes += answer.pieces?.length ?? 0;
      if (!answer.error) g.forget(share.id);
      // A delete stays a delete: nothing of the share is left in the store.
      if (!answer.error) seen.left += [...store].filter((key) => key.startsWith(`${share.id}/`)).length;
    } else {
      g.now += [1, 500, 5 * SECOND, 20 * SECOND, 70 * SECOND, 3 * MINUTE][random(6)];
      for (const flight of flights.splice(0).filter((flight) => g.now - flight.at < 4 * MINUTE || finish(flight, false))) flights.push(flight);
    }
    if (answer.error) seen.refusedWrites += g.kv.writes - before;
    if (days.has(date(g.now))) today().charged = g.day();
    seen.flying = Math.max(seen.flying, flights.length);
    for (let s = 0; s < (senders ?? 0); s++) {
      seen.own = Math.max(seen.own ?? 0, flights.filter((flight) => flight.by === `sender${s}`).length);
      const used = g.kv.get(`sender/${date(g.now)}/sender${s}`);
      if (!used) continue;
      for (const [what, amount] of Object.entries({ bytes: used.bytes, shares: used.starts.length, asks: used.asks, deletes: used.deletes })) {
        seen.most[what] = Math.max(seen.most[what] ?? 0, amount);
      }
    }
  }
  return seen;
}

test("any order of calls keeps the limits: 100 MiB, 800 writes and 500 deletes a day, 12 pieces in flight", () => {
  const large = crowd(1, [LEAST, 300000, PIECE, PIECE + 1, 20 * MiB, MOST], 12000, [10, 86, 92, 93], 24);
  const small = crowd(2, [LEAST, LEAST + 1, 5000], 24000, [22, 70, 96, 98], 40);
  for (const seen of [large, small]) {
    assert.equal(seen.refusedWrites, 0);
    assert.equal(seen.left, 0);
    assert.ok(seen.flying <= 12);
    assert.ok(seen.days.size >= 2);
    for (const [day, { charged, ...real }] of seen.days) {
      assert.ok(real.bytes <= 100 * MiB && real.writes <= 800 && real.deletes <= 500, `${day}: ${JSON.stringify(real)}`);
      assert.deepEqual(charged, real, `${day}: the gate has counted what happened`);
    }
  }
  const few = crowd(3, [LEAST, PIECE, 20 * MiB, MOST], 24000, [15, 70, 92, 95], 12, 3);
  assert.equal(few.refusedWrites, 0);
  assert.equal(few.own, 3);
  assert.ok(few.most.bytes <= 50 * MiB && few.most.bytes > 45 * MiB, `${few.most.bytes}`);
  assert.ok(few.most.shares <= 10 && few.most.asks <= 30 && few.most.deletes <= 60, JSON.stringify(few.most));
  // Both runs did reach what they were to reach.
  assert.equal(large.flying, 12);
  assert.ok([...large.days.values()].some((real) => real.bytes > 90 * MiB));
  assert.ok([...small.days.values()].some((real) => real.writes === 800 && real.deletes === 500));
});
