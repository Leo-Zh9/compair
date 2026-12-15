import { parseId, apiError } from "@/lib/http";
import { proxy } from "@/lib/upstream";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return apiError(400, "invalid_id", "revision id must be a positive integer");
  return proxy(req, `/api/revisions/${id}/state`, { "cache-control": "no-store" });
}
