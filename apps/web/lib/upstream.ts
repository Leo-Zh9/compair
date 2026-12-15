import "server-only";
import { apiUrl } from "./env";
import { apiError } from "./http";

// Passes a Go service response through to the browser, body streamed as it arrives.
export async function proxy(req: Request, path: string, extraHeaders: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await fetch(`${apiUrl()}${path}`, { signal: req.signal, cache: "no-store" });
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    return apiError(502, "api_unreachable", `analysis service unreachable: ${(e as Error).message}`);
  }
  const headers = new Headers(extraHeaders);
  for (const h of ["content-type", "content-disposition"]) {
    const v = res.headers.get(h);
    if (v && !headers.has(h)) headers.set(h, v);
  }
  return new Response(res.body, { status: res.status, headers });
}
