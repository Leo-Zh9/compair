import { parseId, apiError } from "@/lib/http";
import { proxy } from "@/lib/upstream";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return apiError(400, "invalid_id", "comparison id must be a positive integer");
  const csv = new URL(req.url).searchParams.get("format") === "csv";
  const name = `compair-comparison-${id}.${csv ? "csv" : "json"}`;
  return proxy(req, `/api/comparisons/${id}/report${csv ? "?format=csv" : ""}`, {
    "content-disposition": `attachment; filename="${name}"`,
    "cache-control": "no-store",
  });
}
