// Counts finished comparisons and runs by kind and day. Only the kind, the day and the count are stored.
// Pages of the earlier address can still be open.
const SITES = ["https://compair3d.vercel.app", "https://compair-cad.vercel.app"];
const PAGES = ["own-files", "sample", "pull-request"] as const;
// The GitHub Action, the compair program and review.mjs. They are no browsers and send no origin.
const TOOLS = ["action", "command-line"] as const;
const LONGEST = 12;
// Cubot is a phone brand.
const SCRIPT = /(?<!\bcu)bots?\b|crawl|spider|headless|preview\b|externalhit|embedly|^whatsapp|\b(curl|wget|python|node|axios|go-http|undici)\b|playwright|puppeteer|selenium|phantomjs|lighthouse/i;

export type Kind = (typeof PAGES | typeof TOOLS)[number];

export interface Store {
  add(kind: Kind, day: string): Promise<void>;
}

export function redis(url: string, token: string, send: typeof fetch = fetch): Store {
  return {
    async add(kind, day) {
      const answer = await send(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(["HINCRBY", "usage", `${day} ${kind}`, 1]),
        signal: AbortSignal.timeout(3000),
      });
      if (!answer.ok) throw new Error("not stored");
    },
  };
}

// Addresses stay in memory, for the current minute only.
const recent = new Map<string, number>();
let minute = 0;

function allowed(address: string, now: number, most: number): boolean {
  const current = Math.floor(now / 60_000);
  if (current !== minute) recent.clear();
  minute = current;
  const used = recent.get(address) ?? 0;
  if (used >= most) return false;
  recent.set(address, used + 1);
  return true;
}

export async function count(request: Request, store: Store, now: number): Promise<void> {
  try {
    const { headers } = request;
    const agent = headers.get("user-agent")?.trim();
    const address = headers.get("x-real-ip");
    const origin = headers.get("origin"), tool = origin === null;
    if (!address || (!tool && (!SITES.includes(origin) || !agent || SCRIPT.test(agent)))) return;
    if (Number(headers.get("content-length")) > LONGEST) return;
    const body = await request.text();
    const kind = (tool ? TOOLS : PAGES).find((known) => known === body);
    if (kind && allowed(address, now, tool ? 60 : 10)) await store.add(kind, new Date(now).toISOString().slice(0, 10));
  } catch {
    // The error could hold the address of the store.
    console.error("A comparison was not counted.");
  }
}

export async function POST(request: Request): Promise<Response> {
  const { VERCEL_ENV, KV_REST_API_URL: url, KV_REST_API_TOKEN: token } = process.env;
  if (VERCEL_ENV === "production" && url && token) await count(request, redis(url, token), Date.now());
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
