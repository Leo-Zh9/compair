import type { WhereUsedResponse } from "@/lib/contracts";
import { whereUsed } from "@/lib/data";
import { apiError, parseId } from "@/lib/http";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const revisionId = parseId((await ctx.params).id);
  const versionId = parseId(new URL(req.url).searchParams.get("version") ?? "");
  if (!revisionId || !versionId) return apiError(400, "invalid_id", "revision id and ?version= are required");
  const rows = await whereUsed(revisionId, versionId);
  return Response.json({ revisionId, versionId, rows } satisfies WhereUsedResponse);
}
