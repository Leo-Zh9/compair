// The share service: routing, CORS and the endpoints. It stores opaque pieces, returns them and deletes
// them for the sharer. It never gets a key and does no encryption. The store, the gate, the clock and
// the settings come in as arguments.
import { LEAST, MOST, PIECE } from "./gate.mjs";

const MINUTE = 60000;
const WEEK = 7 * 1440 * MINUTE; // a share is kept for 7 days from the minute in its id
const BODY = 4096; // the longest JSON request
const STALL = 30000; // a piece may stay this long without a byte
const SLOW = 4 * MINUTE; // and take this long in all: the gate gives a piece up after 5 minutes
const ID = /^[0-9a-z]{1,8}-[\w-]{22}$/; // the minute of creation in base 36, then 128 random bits
const BEARER = /^Bearer ([\w-]{22})$/;
const STATUS = {
  bad_request: 400, bad_id: 400, bad_index: 400, bad_length: 400, bad_origin: 403, bad_token: 403,
  not_found: 404, not_there: 404, bad_method: 405, stored: 409, expired: 410, too_late: 410,
  length_required: 411, too_large: 413, attempts: 429, busy: 429, day_full: 429, sender_full: 429,
  gate_down: 503, store_refused: 503, uploads_off: 503,
};
const PREFLIGHT = {
  "access-control-allow-methods": "GET, POST, PUT, DELETE",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};
const EXPOSED = "compair-pieces, compair-bytes, compair-expires, retry-after";
// What comes back is never a web page.
const OPAQUE = {
  "content-type": "application/octet-stream",
  "content-disposition": "attachment",
  "content-security-policy": "default-src 'none'; sandbox",
};

const json = (status, body, headers) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const refuse = ({ error, retry }) => json(STATUS[error] ?? 503, { error }, retry ? { "retry-after": String(retry) } : {});
const done = () => new Response(null, { status: 204 });
const created = (id) => parseInt(id, 36) * MINUTE; // parseInt stops at the hyphen
const expires = (id) => new Date(created(id) + WEEK).toISOString();
const text = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const random = () => text(crypto.getRandomValues(new Uint8Array(16)));
const utf8 = (value) => new TextEncoder().encode(value);
const hash = async (token) => text(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(token))));
const bearer = (request) => BEARER.exec(request.headers.get("authorization") ?? "")?.[1];
const keyed = (vars) => (vars.SENDER_KEY ?? "").length >= 32;

// One IPv6 network has 2^64 addresses of its own, so only the first half of such an address counts.
function network(address) {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head, tail] = address.split("::").map((part) => (part ? part.split(":") : []));
  const zeros = tail ? Array(8 - head.length - tail.length).fill("0") : [];
  return [...head, ...zeros, ...(tail ?? [])].slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":");
}

// The sender of a request: a fingerprint of its network address under the secret SENDER_KEY, another
// one every day. The address goes no further than this. null without the secret or an address.
async function sender(request, { vars, now }) {
  const address = request.headers.get("cf-connecting-ip"); // set by Cloudflare
  if (!address || !keyed(vars)) return null;
  const key = await crypto.subtle.importKey("raw", utf8(vars.SENDER_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const day = new Date(now()).toISOString().slice(0, 10);
  return text(new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(`${day} ${network(address)}`))));
}

// The body as text, or null when it is longer than 4,096 bytes. Nothing beyond that is read.
async function small(request) {
  if (Number(request.headers.get("content-length")) > BODY) return null;
  const bytes = new Uint8Array(BODY), reader = request.body?.getReader();
  let length = 0;
  for (let part = await reader?.read(); part && !part.done; part = await reader.read()) {
    if (length + part.value.length > BODY) {
      await reader.cancel();
      return null;
    }
    bytes.set(part.value, length);
    length += part.value.length;
  }
  return new TextDecoder().decode(bytes.subarray(0, length));
}

// POST /v1/shares {"bytes": N}: asks the gate for room. Nothing is written to the store.
async function create(request, parts) {
  const { vars, now, ask } = parts;
  // Nothing is taken in from a sender who cannot be told from the others.
  const by = vars.UPLOADS === "on" ? await sender(request, parts) : null;
  if (!by) return refuse({ error: "uploads_off" });
  let wish;
  try {
    const body = await small(request);
    if (body === null) return refuse({ error: "too_large" });
    wish = JSON.parse(body);
  } catch {
    return refuse({ error: "bad_request" });
  }
  const bytes = wish?.bytes;
  if (!Number.isInteger(bytes) || bytes < LEAST) return refuse({ error: "bad_request" });
  if (bytes > MOST) return refuse({ error: "too_large" });
  const id = `${Math.floor(now() / MINUTE).toString(36)}-${random()}`;
  const upload = random(), remove = random();
  const room = await ask("admit", { id, bytes, up: await hash(upload), del: await hash(remove), by });
  if (room.error) return refuse(room);
  return json(201, { id, pieces: room.pieces, piece: PIECE, upload, delete: remove, expires: expires(id) });
}

// The body of a piece as the store gets it, counted here. It fails as soon as it is longer than
// announced, when it ends shorter, after 30 seconds without a byte and after 4 minutes.
function measured(body, bytes, { now, every }) {
  const began = now(), piece = { wrong: false };
  let seen = 0, last = began, control;
  const counter = new TransformStream({
    start(controller) {
      control = controller;
    },
    transform(chunk, controller) {
      seen += chunk.byteLength;
      last = now();
      piece.wrong = seen > bytes;
      if (piece.wrong) throw new Error("longer than announced");
      controller.enqueue(chunk);
    },
    flush() {
      piece.wrong = seen < bytes;
      if (piece.wrong) throw new Error("shorter than announced");
    },
  });
  piece.stop = every(10000, () => {
    if (now() - last >= STALL || now() - began >= SLOW) control.error(new Error("too slow"));
  });
  piece.stream = body.pipeThrough(counter);
  return piece;
}

// PUT /v1/shares/<id>/<i>: streams one piece into the store, if the gate lets it begin.
async function write(request, parts, id, i) {
  const { vars, store, ask } = parts;
  const by = vars.UPLOADS === "on" ? await sender(request, parts) : null;
  if (!by) return refuse({ error: "uploads_off" });
  const length = request.headers.get("content-length");
  if (length === null) return refuse({ error: "length_required" });
  if (!/^\d+$/.test(length) || !request.body) return refuse({ error: "bad_length" });
  const token = bearer(request);
  if (!token) return refuse({ error: "bad_token" });
  const bytes = Number(length), key = `s/${id}/${i}`;
  const begun = await ask("begin", { id, i, bytes, up: await hash(token), by });
  if (begun.error) return refuse(begun);
  const work = (async () => {
    const piece = measured(request.body, bytes, parts), end = { id, i, try: begun.try, bytes, stored: true, by };
    try {
      // The store lets the piece go by itself, 7 days after the minute in the id.
      await store.put(key, piece.stream, { until: (created(id) + WEEK) / 1000, meta: { n: begun.pieces, bytes: begun.bytes } });
    } catch {
      end.stored = false;
    }
    piece.stop();
    let heard = await ask("end", end);
    if (heard.error === "gate_down") heard = await ask("end", end); // the gate counts an end once, however often it is told
    if (!end.stored) return piece.wrong ? "bad_length" : "store_refused";
    if (!heard.error) return null;
    // Stored, but the share was deleted meanwhile, or the gate could not count the piece: it must not stay.
    try {
      await store.remove([key]);
    } catch {
      return "store_refused";
    }
    return heard.error;
  })();
  parts.wait(work); // all of this happens even when the sender has gone away
  const error = await work;
  return error ? refuse({ error }) : done();
}

// GET /v1/shares/<id>/<i>: the age is judged by the id alone, then one read. The gate is never asked.
async function read({ store, now }, id, i) {
  if (now() - created(id) > WEEK) return refuse({ error: "expired" });
  let piece;
  try {
    piece = await store.get(`s/${id}/${i}`);
  } catch {
    return refuse({ error: "store_refused" });
  }
  if (!piece) return refuse({ error: "not_there" });
  const { n, bytes } = piece.meta ?? {};
  if (!Number.isInteger(n) || !Number.isInteger(bytes)) {
    await piece.body.cancel(); // not a value that this service wrote
    return refuse({ error: "store_refused" });
  }
  const about = { "compair-pieces": String(n), "compair-bytes": String(bytes), "compair-expires": expires(id) };
  return new Response(piece.body, { headers: { ...OPAQUE, ...about } });
}

// DELETE /v1/shares/<id>: the gate checks the token and names the pieces that may be in the store.
// They are removed, and only then the gate forgets the share. If the removal fails, the same token
// works again. Without a fingerprint, all deletes share one sender's limit.
async function remove(request, parts, id) {
  const { store, ask } = parts;
  const token = bearer(request);
  if (!token) return refuse({ error: "bad_token" });
  const del = await hash(token), by = (await sender(request, parts)) ?? "unknown";
  const work = (async () => {
    const found = await ask("close", { id, del, by });
    if (found.error) return found;
    try {
      await store.remove(found.pieces.map((i) => `s/${id}/${i}`));
    } catch {
      return { error: "store_refused" };
    }
    const forgotten = await ask("forget", { id, del });
    return forgotten.error ? forgotten : null;
  })();
  parts.wait(work); // all of this happens even when the sender has gone away
  const refused = await work;
  return refused ? refuse(refused) : done();
}

async function route(request, parts) {
  const at = /^\/v1\/(?:(health)|shares(?:\/([^/]+)(?:\/([^/]+))?)?)$/.exec(new URL(request.url).pathname);
  if (!at) return refuse({ error: "not_found" });
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PREFLIGHT });
  const [, health, id, piece] = at;
  const call = `${request.method} ${health ?? (piece ? "piece" : id ? "share" : "shares")}`;
  const { vars } = parts;
  const uploads = vars.UPLOADS === "on" && keyed(vars) ? "on" : "off";
  if (call === "GET health") return json(200, { ok: true, version: vars.VERSION, uploads });
  // A gate that cannot answer is no reason for an error page.
  const ask = async (rule, args) => {
    try {
      return await parts.gate(rule, args);
    } catch {
      return { error: "gate_down" };
    }
  };
  if (call === "POST shares") return create(request, { ...parts, ask });
  if (id !== undefined && !ID.test(id)) return refuse({ error: "bad_id" });
  if (piece !== undefined && !/^[0-5]$/.test(piece)) return refuse({ error: "bad_index" });
  if (call === "DELETE share") return remove(request, { ...parts, ask }, id);
  if (call === "GET piece") return read(parts, id, Number(piece));
  if (call === "PUT piece") return write(request, { ...parts, ask }, id, Number(piece));
  return refuse({ error: "bad_method" });
}

// Every answer: never kept by a cache, never guessed to be a page, and CORS headers only for the
// site's own addresses. Another origin may read (the browser then hides the answer) and nothing else.
// A request without an Origin, from a script, is served: the limits are the protection, not CORS.
export async function serve(request, parts) {
  const origin = request.headers.get("origin");
  const ours = Boolean(origin) && (parts.vars.ORIGINS ?? "").split(/[\s,]+/).includes(origin);
  const served = origin === null || ours || request.method === "GET";
  const answer = served ? await route(request, parts) : refuse({ error: "bad_origin" });
  answer.headers.set("cache-control", "no-store");
  answer.headers.set("x-content-type-options", "nosniff");
  answer.headers.set("vary", "origin");
  if (ours) {
    answer.headers.set("access-control-allow-origin", origin);
    answer.headers.set("access-control-expose-headers", EXPOSED);
  }
  return answer;
}
