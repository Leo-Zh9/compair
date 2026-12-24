// The limits of the service, as rules over a small key-value interface (get, put, delete, list).
// One call runs at a time and nothing here waits, so every decision is exact. A refused call writes nothing.
export const PIECE = 8388608; // 8 MiB; one value in the store may hold 25 MiB
export const MOST = 6 * PIECE; // a share: 48 MiB
export const LEAST = 4136; // the smallest sealed result
const DAY_BYTES = 104857600; // 100 MiB stored a day, by everybody together
const DAY_WRITES = 800; // pieces handed to the store a day, stored or not; the store takes 1,000 writes
const DAY_DELETES = 500; // pieces removed from the store a day; the store takes 1,000 deletes
const FLYING = 12; // pieces on their way into the store at one time
const TRIES = 3;
const MINUTE = 60000;
const DAY = 1440 * MINUTE;
const QUIET = 3 * MINUTE; // a stored piece keeps room for the rest of its share this long
const LOST = 5 * MINUTE; // a piece whose end never came is given up
const WINDOW = 30 * MINUTE; // the time to upload a share
const KEPT = 8 * DAY; // share records and day counts

const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const size = (bytes, i) => Math.min(PIECE, bytes - i * PIECE);
const midnight = (now) => Math.ceil((DAY - (now % DAY)) / 1000);

// What holds at this moment. `live` has the shares that hold room or have pieces in flight:
// { until, left, fly: { <i>: { try, at, bytes } } }. A hold keeps `left` bytes until `until`.
// Only bytes that arrived hold room: a request for room and the begin of a piece hold nothing.
// A piece in flight for 5 minutes is given up: nothing is known of it and nothing is charged.
function open(kv, now) {
  const book = { live: kv.get("live") ?? {}, days: new Map(), changed: new Set() };
  for (const share of Object.values(book.live)) {
    for (const [i, flight] of Object.entries(share.fly)) if (now - flight.at >= LOST) delete share.fly[i];
  }
  return book;
}

function count(kv, book, ms) {
  const day = date(ms);
  if (!book.days.has(day)) book.days.set(day, kv.get(`day/${day}`) ?? { bytes: 0, writes: 0, deletes: 0 });
  return book.days.get(day);
}

function charge(kv, book, now, what, amount) {
  count(kv, book, now)[what] += amount;
  book.changed.add(date(now));
}

// Room that is taken: what a hold keeps for the rest of its share, or else the pieces in flight.
function taken(live, now) {
  const sum = { bytes: 0, flying: 0 };
  for (const share of Object.values(live)) {
    const flights = Object.values(share.fly);
    sum.flying += flights.length;
    sum.bytes += now < share.until ? share.left : flights.reduce((all, flight) => all + flight.bytes, 0);
  }
  return sum;
}

// The answer when the day cannot take these bytes and writes beside what is stored and taken.
function full(kv, book, now, bytes, writes) {
  const today = count(kv, book, now);
  const tomorrow = today.bytes + bytes > DAY_BYTES || today.writes + writes > DAY_WRITES;
  if (!tomorrow && today.bytes + taken(book.live, now).bytes + bytes <= DAY_BYTES) return null;
  return { error: "day_full", retry: tomorrow ? midnight(now) : 60 };
}

function save(kv, book, now) {
  for (const [id, share] of Object.entries(book.live)) {
    if (!Object.keys(share.fly).length && !(now < share.until && share.left)) delete book.live[id];
  }
  kv.put("live", book.live);
  for (const day of book.changed) kv.put(`day/${day}`, book.days.get(day));
  if (kv.get("swept") === date(now)) return;
  // The first call of a new day that changes anything removes what is older than 8 days, and shares
  // whose time to upload is over with nothing that could be in the store.
  const old = [];
  for (const [key, share] of kv.list({ prefix: "share/" })) {
    const empty = now - share.at > WINDOW && !share.stored.some(Boolean) && !share.open.some(Boolean);
    if (empty || now - share.at > KEPT) old.push(key);
  }
  for (const [key] of kv.list({ prefix: "day/" })) if (key < `day/${date(now - KEPT)}`) old.push(key);
  for (const key of old) kv.delete(key);
  kv.put("swept", date(now));
}

const rules = {
  // A share is let in when the day has room for it now. Nothing is kept for it until bytes arrive.
  // `up` and `del` are the hashes of its two tokens; the tokens never come here.
  admit(kv, now, on, { id, bytes, up, del }) {
    if (!on) return { error: "uploads_off" };
    if (!Number.isInteger(bytes) || bytes < LEAST || bytes > MOST) return { error: "bad_request" };
    const book = open(kv, now), pieces = Math.ceil(bytes / PIECE);
    const no = full(kv, book, now, bytes, pieces);
    if (no) return no;
    // Per piece: the tries, one bit in `open` for every try whose end is not known, and whether it is stored.
    const each = (value) => Array(pieces).fill(value);
    kv.put(`share/${id}`, { at: now, bytes, up, del, tries: each(0), open: each(0), stored: each(false) });
    save(kv, book, now);
    return { pieces };
  },

  // A piece is about to be handed to the store. That counts as a write, however it ends.
  begin(kv, now, on, { id, i, bytes, up }) {
    if (!on) return { error: "uploads_off" };
    const share = kv.get(`share/${id}`);
    if (!share || share.closed || now - share.at > WINDOW) return { error: "too_late" };
    if (share.up !== up) return { error: "bad_token" };
    if (!Number.isInteger(i) || i < 0 || i >= share.tries.length) return { error: "bad_index" };
    if (bytes !== size(share.bytes, i)) return { error: "bad_length" };
    if (share.stored[i]) return { error: "stored" };
    if (share.tries[i] >= TRIES) return { error: "attempts" };
    const book = open(kv, now), mine = book.live[id] ?? { until: 0, left: 0, fly: {} };
    if (taken(book.live, now).flying >= FLYING || mine.fly[i]) return { error: "busy", retry: 10 };
    // A hold covers the piece. A share without a hold needs room for the piece now, and takes no
    // more than that.
    const no = full(kv, book, now, now < mine.until ? 0 : bytes, 1);
    if (no) return no;
    share.tries[i] += 1;
    share.open[i] |= 1 << share.tries[i];
    mine.fly[i] = { try: share.tries[i], at: now, bytes };
    book.live[id] = mine;
    charge(kv, book, now, "writes", 1);
    kv.put(`share/${id}`, share);
    save(kv, book, now);
    return { try: share.tries[i], pieces: share.tries.length, bytes: share.bytes };
  },

  // The write ended. Stored bytes are charged to the day in which they were stored, also when the
  // share was deleted meanwhile: then the answer says that the piece has to be removed again.
  end(kv, now, on, { id, i, try: attempt, bytes, stored }) {
    const share = kv.get(`share/${id}`), gone = !share || Boolean(share.closed);
    if (!share || share.open[i] & (1 << attempt)) { // else it was told before and the answer got lost
      const book = open(kv, now);
      if (book.live[id]?.fly[i]?.try === attempt) delete book.live[id].fly[i];
      if (stored) charge(kv, book, now, "bytes", bytes);
      if (stored && gone) charge(kv, book, now, "deletes", 1);
      if (stored && !gone && !share.stored[i]) {
        share.stored[i] = true;
        // The piece keeps room for the rest of its share for 3 minutes, if the day has that room.
        const mine = (book.live[id] ??= { until: 0, left: 0, fly: {} });
        mine.left = share.stored.reduce((all, there, j) => all + (there ? 0 : size(share.bytes, j)), 0);
        mine.until = now + QUIET;
        if (full(kv, book, now, 0, 0)) mine.until = 0;
      }
      if (share) {
        share.open[i] &= ~(1 << attempt);
        kv.put(`share/${id}`, share);
      }
      if (share || stored) save(kv, book, now);
    }
    return stored && gone ? { error: "too_late" } : {};
  },

  // Deleting, first call: the token is checked and no piece begins any more. The answer lists the
  // pieces that may be in the store: stored ones and ones whose end never came. A piece in flight
  // would land after the removal, so the sharer waits for it.
  close(kv, now, on, { id, del }) {
    const share = kv.get(`share/${id}`);
    if (!share) return { error: "not_there" };
    if (share.del !== del) return { error: "bad_token" };
    const book = open(kv, now);
    if (Object.keys(book.live[id]?.fly ?? {}).length) return { error: "busy", retry: 10 };
    const pieces = share.stored.flatMap((stored, i) => (stored || share.open[i] ? [i] : []));
    if (count(kv, book, now).deletes + pieces.length > DAY_DELETES) return { error: "day_full", retry: midnight(now) };
    if (pieces.length) charge(kv, book, now, "deletes", pieces.length);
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
};

export function decide(kv, on, rule, args, now) {
  return Object.hasOwn(rules, rule) ? rules[rule](kv, now, on, args) : { error: "bad_request" };
}
