import type { RequestComparisonRequest, RequestComparisonResponse } from "@/lib/contracts";
import { getRevisionBySeq } from "@/lib/data";
import { pool } from "@/lib/db";
import { apiError, parseId, readJson } from "@/lib/http";

// Returns the comparison for a (base, head) pair, or queues a compare job for the
// analysis service when none exists yet.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const assemblyId = parseId((await ctx.params).id);
  if (!assemblyId) return apiError(400, "invalid_id", "assembly id must be a positive integer");
  const body = await readJson<RequestComparisonRequest>(req);
  const baseSeq = Number(body?.baseSeq);
  const headSeq = Number(body?.headSeq);
  if (!Number.isInteger(baseSeq) || !Number.isInteger(headSeq)) {
    return apiError(400, "invalid_request", "baseSeq and headSeq are required");
  }
  if (baseSeq >= headSeq) return apiError(400, "invalid_order", "the base revision must be older than the head revision");
  const [base, head] = await Promise.all([getRevisionBySeq(assemblyId, baseSeq), getRevisionBySeq(assemblyId, headSeq)]);
  if (!base || !head) return apiError(404, "revision_not_found", "both revisions must exist in this assembly");
  if (base.status !== "ready" || head.status !== "ready") {
    return apiError(409, "not_ready", "both revisions must have finished importing");
  }
  const existing = await pool().query(
    `select id from comparisons where base_revision_id = $1 and head_revision_id = $2 order by id desc limit 1`,
    [base.id, head.id],
  );
  if (existing.rows.length > 0) {
    return Response.json({
      status: "exists",
      comparisonId: Number(existing.rows[0].id),
      headRevisionId: head.id,
    } satisfies RequestComparisonResponse);
  }
  await pool().query(
    `insert into analysis_jobs (kind, revision_id, payload) values ('compare', $1, $2)
     on conflict (revision_id, kind) where state in ('queued', 'running') and revision_id is not null do nothing`,
    [head.id, JSON.stringify({ base: base.id, head: head.id })],
  );
  return Response.json(
    { status: "queued", comparisonId: null, headRevisionId: head.id } satisfies RequestComparisonResponse,
    { status: 202 },
  );
}
