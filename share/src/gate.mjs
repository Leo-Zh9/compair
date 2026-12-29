// The limits of the service, as rules over a small key-value interface (get, put, delete, list).
// One call runs at a time and nothing here waits, so every decision is exact. A refused call writes nothing.
// `by` is the sender of a call: a fingerprint that changes every day, never an address.
export const PIECE = 8388608; // 8 MiB; one value in the store may hold 25 MiB
export const MOST = 6 * PIECE; // a share: 48 MiB
export const LEAST = 4136; // the smallest sealed result
const DAY_BYTES = 104857600; // 100 MiB stored a day, by everybody together
const DAY_WRITES = 800; // pieces handed to the store a day, stored or not; the store takes 1,000 writes
const DAY_DELETES = 500; // pieces removed from the store a day; the store takes 1,000 deletes
const FLYING = 12; // pieces on their way into the store at one time
const TRIES = 3;
// Each sender's own limits. The bytes are half of the day, and at least one share of the largest size.
const SENDER_BYTES = 52428800; // 50 MiB stored a day
const HOUR_SHARES = 5; // shares that begin in an hour
const DAY_SHARES = 10; // and in a day
const SENDER_FLYING = 3; // pieces on their way into the store at one time
const SENDER_DELETES = 60; // pieces removed from the store a day
const ASKS = 30; // requests for room a day that are let in
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 1440 * MINUTE;
const QUIET = 3 * MINUTE; // a stored piece keeps room for the rest of its share this long
const LOST = 5 * MINUTE; // a piece whose end never came is given up
const WINDOW = 30 * MINUTE; // the time to upload a share
const KEPT = 8 * DAY; // share records and day counts

const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const size = (bytes, i) => Math.min(PIECE, bytes - i * PIECE);
const midnight = (now) => Math.ceil((DAY - (now % DAY)) / 1000);

const senderKey = (ms, by) => `sender/${date(ms)}/${by}`;

// A count of a day, of everybody (day/<date>) or of one sender (sender/<date>/<by>).
function record(kv, book, key) {
  if (!book.records.has(key)) {
    const empty = key.startsWith("day/") ? { writes: 0 } : { asks: 0, starts: [] };
    book.records.set(key, kv.get(key) ?? { bytes: 0, deletes: 0, ...empty });
  }
  return book.records.get(key);
}

const count = (kv, book, ms) => record(kv, book, `day/${date(ms)}`);

function charge(kv, book, key, what, amount) {
  record(kv, book, key)[what] += amount;
  book.changed.add(key);
}

// What holds at this moment. `live` has the shares that hold room or have pieces in flight:
// { until, left, by, fly: { <i>: { try, at, bytes, by } } }. A hold keeps `left` bytes until `until`.
// Only bytes that arrived hold room: a request for room and the begin of a piece hold nothing.
// A piece in flight for 5 minutes is given up. It is counted as stored and noted in `lost`, under
// <id>/<i>, until it is known whether the store has it.
function open(kv, now) {
  const book = { live: kv.get("live") ?? {}, lost: kv.get("lost") ?? {}, records: new Map(), changed: new Set() };
  for (const [id, share] of Object.entries(book.live)) {
    for (const [i, flight] of Object.entries(share.fly)) {
      if (now - flight.at < LOST) continue;
      delete share.fly[i];
      if (!flight.bytes) continue; // counted before
      // The fingerprint of an earlier day is not kept.
      const by = date(flight.at) === date(now) ? flight.by : undefined;
      book.lost[`${id}/${i}`] = { bytes: flight.bytes, at: flight.at, by, look: now };
      share.left = Math.max(0, share.left - flight.bytes);
      charge(kv, book, `day/${date(flight.at)}`, "bytes", flight.bytes);
      if (by) charge(kv, book, senderKey(now, by), "bytes", flight.bytes);
    }
  }
  return book;
}

// A piece that was counted as lost is not in the store.
function giveBack(kv, book, now, key) {
  const { bytes, at, by } = book.lost[key];
  delete book.lost[key];
  charge(kv, book, `day/${date(at)}`, "bytes", -bytes);
  if (by && date(at) === date(now)) charge(kv, book, senderKey(now, by), "bytes", -bytes);
}

// Room that is taken, by everybody or by one sender: for each share what its hold keeps or what its
// pieces in flight bring, whichever is more.
function taken(live, now, by) {
  const sum = { bytes: 0, flying: 0 };
  for (const share of Object.values(live)) {
    const flights = Object.values(share.fly).filter((flight) => !by || flight.by === by);
    const held = now < share.until && (!by || share.by === by) ? share.left : 0;
    sum.flying += flights.length;
    sum.bytes += Math.max(held, flights.reduce((all, flight) => all + flight.bytes, 0));
  }
  return sum;
}

// The answer when the day cannot take these bytes and writes beside what is stored and taken.
// `extra` is what the bytes add to the room that is taken.
function full(kv, book, now, bytes, writes, extra = bytes) {
  const today = count(kv, book, now);
  const tomorrow = today.bytes + bytes > DAY_BYTES || today.writes + writes > DAY_WRITES;
  if (!tomorrow && today.bytes + taken(book.live, now).bytes + extra <= DAY_BYTES) return null;
  return { error: "day_full", retry: tomorrow ? midnight(now) : 60 };
}

const usedUp = (now) => ({ error: "sender_full", retry: midnight(now) });

// The same for the bytes of one sender's day.
function over(kv, book, now, by, bytes, extra = bytes) {
  const used = record(kv, book, senderKey(now, by));
  if (used.bytes + bytes > SENDER_BYTES) return usedUp(now);
  if (used.bytes + taken(book.live, now, by).bytes + extra <= SENDER_BYTES) return null;
  return { error: "sender_full", retry: 60 };
}

// The answer when the sender has begun as many shares as an hour or a day gives.
function started({ starts }, now) {
  if (starts.length >= DAY_SHARES) return usedUp(now);
  const hour = starts.filter((at) => now - at < HOUR);
  if (hour.length < HOUR_SHARES) return null;
  return { error: "sender_full", retry: Math.min(midnight(now), Math.ceil((hour[0] + HOUR - now) / 1000)) };
}

function save(kv, book, now) {
  for (const [id, share] of Object.entries(book.live)) {
    if (!Object.keys(share.fly).length && !(now < share.until && share.left)) delete book.live[id];
  }
  const sweep = kv.get("swept") !== date(now);
  if (sweep) for (const [key, lost] of Object.entries(book.lost)) if (date(lost.at) !== date(now)) delete book.lost[key];
  kv.put("live", book.live);
  if (Object.keys(book.lost).length) kv.put("lost", book.lost);
  else kv.delete("lost");
  for (const key of book.changed) kv.put(key, book.records.get(key));
  if (!sweep) return;
  // The first call of a new day that changes anything removes the records of senders of earlier days,
  // what is older than 8 days, and shares whose time to upload is over with nothing that could be in
  // the store.
  const old = [];
  for (const [key, share] of kv.list({ prefix: "share/" })) {
    const empty = now - share.at > WINDOW && !share.stored.some(Boolean) && !share.open.some(Boolean);
    if (empty || now - share.at > KEPT) old.push(key);
  }
  for (const [key] of kv.list({ prefix: "day/" })) if (key < `day/${date(now - KEPT)}`) old.push(key);
  for (const [key] of kv.list({ prefix: "sender/" })) if (key < `sender/${date(now)}`) old.push(key);
  for (const key of old) kv.delete(key);
  kv.put("swept", date(now));
}

const rules = {
  // A share is let in when the day and the sender have room for it now. Nothing is kept for it until
  // bytes arrive. `up` and `del` are the hashes of its two tokens; the tokens never come here.
  admit(kv, now, on, { id, bytes, up, del, by }) {
    if (!on) return { error: "uploads_off" };
    if (!Number.isInteger(bytes) || bytes < LEAST || bytes > MOST) return { error: "bad_request" };
    const book = open(kv, now), pieces = Math.ceil(bytes / PIECE), key = senderKey(now, by), used = record(kv, book, key);
    const no = (used.asks >= ASKS ? usedUp(now) : null) ?? started(used, now)
      ?? over(kv, book, now, by, bytes) ?? full(kv, book, now, bytes, pieces);
    if (no) return no;
    charge(kv, book, key, "asks", 1);
    // Per piece: the tries, one bit in `open` for every try whose end is not known, and whether it is stored.
    const each = (value) => Array(pieces).fill(value);
    kv.put(`share/${id}`, { at: now, bytes, up, del, tries: each(0), open: each(0), stored: each(false) });
    save(kv, book, now);
    return { pieces };
  },

  // A piece is about to be handed to the store. That counts as a write, however it ends.
  begin(kv, now, on, { id, i, bytes, up, by }) {
    if (!on) return { error: "uploads_off" };
    const share = kv.get(`share/${id}`);
    if (!share || share.closed || now - share.at > WINDOW) return { error: "too_late" };
    if (share.up !== up) return { error: "bad_token" };
    if (!Number.isInteger(i) || i < 0 || i >= share.tries.length) return { error: "bad_index" };
    if (bytes !== size(share.bytes, i)) return { error: "bad_length" };
    if (share.stored[i]) return { error: "stored" };
    if (share.tries[i] >= TRIES) return { error: "attempts" };
    const book = open(kv, now), mine = (book.live[id] ??= { until: 0, left: 0, fly: {} });
    const crowded = taken(book.live, now).flying >= FLYING || taken(book.live, now, by).flying >= SENDER_FLYING;
    if (crowded || mine.fly[i]) return { error: "busy", retry: 10 };
    // A piece that was counted as lost needs no room again. A hold covers a piece; without one the
    // piece needs room now, and takes no more than that.
    const more = book.lost[`${id}/${i}`] ? 0 : bytes;
    mine.fly[i] = { try: share.tries[i] + 1, at: now, bytes: more, by };
    // A share counts for its sender when its first piece begins.
    const key = senderKey(now, by), used = record(kv, book, key), first = share.tries.every((tries) => !tries);
    const no = (first ? started(used, now) : null) ?? over(kv, book, now, by, more, 0) ?? full(kv, book, now, more, 1, 0);
    if (no) return no;
    if (first) {
      used.starts.push(now);
      book.changed.add(key);
    }
    share.tries[i] += 1;
    share.open[i] |= 1 << share.tries[i];
    charge(kv, book, `day/${date(now)}`, "writes", 1);
    kv.put(`share/${id}`, share);
    save(kv, book, now);
    return { try: share.tries[i], pieces: share.tries.length, bytes: share.bytes };
  },

  // The write ended. Stored bytes are charged to the day in which they were stored, also when the
  // share was deleted meanwhile: then the answer says that the piece has to be removed again.
  end(kv, now, on, { id, i, try: attempt, bytes, stored, by }) {
    const share = kv.get(`share/${id}`), gone = !share || Boolean(share.closed);
    if (!share || share.open[i] & (1 << attempt)) { // else it was told before and the answer got lost
      const book = open(kv, now), key = `${id}/${i}`, lost = book.lost[key];
      const flight = book.live[id]?.fly[i], began = flight?.try === attempt ? flight.at : now;
      if (flight?.try === attempt) delete book.live[id].fly[i];
      if (stored && lost) delete book.lost[key]; // counted already
      else if (stored) {
        charge(kv, book, `day/${date(now)}`, "bytes", bytes);
        if (date(began) === date(now)) charge(kv, book, senderKey(now, by), "bytes", bytes);
      } else if (lost && !(share?.open[i] & ~(1 << attempt))) giveBack(kv, book, now, key); // no other try can have stored it
      if (stored && gone) charge(kv, book, `day/${date(now)}`, "deletes", 1);
      if (stored && !gone && !share.stored[i]) {
        share.stored[i] = true;
        // For 3 minutes the share keeps room for the rest of it, but for no more than it has stored,
        // if the day and the sender have that room.
        const sum = (wanted) => share.stored.reduce((all, there, j) => all + (wanted(there, j) ? size(share.bytes, j) : 0), 0);
        const mine = (book.live[id] ??= { until: 0, left: 0, fly: {} });
        mine.left = Math.min(sum(Boolean), sum((there, j) => !there && !book.lost[`${id}/${j}`]));
        mine.until = now + QUIET;
        mine.by = by;
        if (full(kv, book, now, 0, 0) || over(kv, book, now, by, 0)) mine.until = 0;
      }
      if (share) {
        share.open[i] &= ~(1 << attempt);
        kv.put(`share/${id}`, share);
      }
      if (share || stored || lost) save(kv, book, now);
    }
    return stored && gone ? { error: "too_late" } : {};
  },

  // Deleting, first call: the token is checked and no piece begins any more. The answer lists the
  // pieces that may be in the store: stored ones and ones whose end never came. A piece in flight
  // would land after the removal, so the sharer waits for it.
  close(kv, now, on, { id, del, by }) {
    const share = kv.get(`share/${id}`);
    if (!share) return { error: "not_there" };
    if (share.del !== del) return { error: "bad_token" };
    const book = open(kv, now);
    if (Object.keys(book.live[id]?.fly ?? {}).length) return { error: "busy", retry: 10 };
    const pieces = share.stored.flatMap((stored, i) => (stored || share.open[i] ? [i] : []));
    if (count(kv, book, now).deletes + pieces.length > DAY_DELETES) return { error: "day_full", retry: midnight(now) };
    const key = senderKey(now, by);
    if (record(kv, book, key).deletes + pieces.length > SENDER_DELETES) return usedUp(now);
    if (pieces.length) {
      charge(kv, book, `day/${date(now)}`, "deletes", pieces.length);
      charge(kv, book, key, "deletes", pieces.length);
    }
    if (pieces.length || !share.closed) {
      kv.put(`share/${id}`, { ...share, closed: true });
      delete book.live[id];
      save(kv, book, now);
    }
    return { pieces };
  },

  // Deleting, second call, only after the pieces are removed from the store.
  forget(kv, now, on, { id, del }) {
    const share = kv.get(`share/${id}`);
    if (!share?.closed || share.del !== del) return { error: "not_there" };
    kv.delete(`share/${id}`);
    return {};
  },

  // The gate woke by itself: it gives up pieces, removes old records and names the pieces that were
  // counted as lost, to be looked for in the store.
  tick(kv, now) {
    const book = open(kv, now), look = [];
    for (const [key, lost] of Object.entries(book.lost)) {
      if (now < lost.look) continue;
      lost.look = now + LOST; // again, if the store gives no answer
      const [id, i] = key.split("/");
      look.push({ id, i: Number(i) });
    }
    save(kv, book, now);
    return { look };
  },

  // What the store has of a piece that was counted as lost. A deleted share gets nothing back.
  looked(kv, now, on, { id, i, stored }) {
    const book = open(kv, now), key = `${id}/${i}`, share = kv.get(`share/${id}`);
    if (!book.lost[key] || book.live[id]?.fly[i]) return {};
    if (!share || share.closed) delete book.lost[key];
    else if (stored) {
      delete book.lost[key];
      share.stored[i] = true;
      share.open[i] = 0; // an end that still comes is not counted again
      kv.put(`share/${id}`, share);
    } else giveBack(kv, book, now, key);
    save(kv, book, now);
    return {};
  },
};

// When the gate has to wake although nobody calls: to give up a piece, to end a hold, to look for a
// piece, or to remove the senders' records of a day. null when there is nothing to wake for.
export function wake(kv) {
  const times = [];
  for (const share of Object.values(kv.get("live") ?? {})) {
    const flights = Object.values(share.fly);
    times.push(...(flights.length ? flights.map((flight) => flight.at + LOST) : [share.until]));
  }
  times.push(...Object.values(kv.get("lost") ?? {}).map((lost) => lost.look));
  const [oldest] = kv.list({ prefix: "sender/", limit: 1 });
  if (oldest) times.push(Date.parse(oldest[0].split("/")[1]) + DAY);
  return times.length ? Math.min(...times) : null;
}

export function decide(kv, on, rule, args, now) {
  return Object.hasOwn(rules, rule) ? rules[rule](kv, now, on, args) : { error: "bad_request" };
}
