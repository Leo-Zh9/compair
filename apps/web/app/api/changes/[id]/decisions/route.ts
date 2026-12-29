import { schema } from "@compair/db";
import { and, desc, eq } from "drizzle-orm";
import {
  DECISIONS,
  type CreateDecisionRequest,
  type DecisionHistoryResponse,
  type DecisionRecord,
} from "@/lib/contracts";
import { listDecisions } from "@/lib/data";
import { db, pgCode } from "@/lib/db";
import { apiError, parseId, readJson } from "@/lib/http";

type Row = typeof schema.reviewDecisions.$inferSelect;

const toRecord = (r: Row): DecisionRecord => ({
  id: r.id,
  changeRecordId: r.changeRecordId,
  decision: r.decision,
  note: r.note,
  reviewer: r.reviewer,
  supersedesId: r.supersedesId,
  headRevisionId: r.headRevisionId,
  createdAt: r.createdAt.toISOString(),
});

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return apiError(400, "invalid_id", "change id must be a positive integer");
  const rows = await listDecisions(id);
  return Response.json({ changeRecordId: id, decisions: rows.map(toRecord) } satisfies DecisionHistoryResponse);
}

class Refusal extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const changeId = parseId((await ctx.params).id);
  if (!changeId) return apiError(400, "invalid_id", "change id must be a positive integer");
  const body = await readJson<CreateDecisionRequest>(req);
  if (!body || !DECISIONS.includes(body.decision)) {
    return apiError(400, "invalid_decision", `decision must be one of ${DECISIONS.join(", ")}`);
  }
  const reviewer = (body.reviewer ?? "").trim();
  const note = (body.note ?? "").trim();
  if (!reviewer || reviewer.length > 100) return apiError(400, "invalid_reviewer", "reviewer name is required (max 100 characters)");
  if (note.length > 4000) return apiError(400, "invalid_note", "note is limited to 4000 characters");
  const supersedesId = body.supersedesId ?? null;
  if (supersedesId !== null && !Number.isSafeInteger(supersedesId)) {
    return apiError(400, "invalid_supersedes", "supersedesId must be a decision id or null");
  }

  try {
    const row = await db().transaction(async (tx) => {
      const [ctxRow] = await tx
        .select({ head: schema.revisions })
        .from(schema.changeRecords)
        .innerJoin(schema.comparisons, eq(schema.comparisons.id, schema.changeRecords.comparisonId))
        .innerJoin(schema.revisions, eq(schema.revisions.id, schema.comparisons.headRevisionId))
        .where(eq(schema.changeRecords.id, changeId));
      if (!ctxRow) throw new Refusal(404, "change_not_found", `no change record ${changeId}`);
      const head = ctxRow.head;

      if (body.decision === "accepted") {
        const [latest] = await tx
          .select({ id: schema.revisions.id, seq: schema.revisions.seq })
          .from(schema.revisions)
          .where(and(eq(schema.revisions.assemblyId, head.assemblyId), eq(schema.revisions.status, "ready")))
          .orderBy(desc(schema.revisions.seq))
          .limit(1);
        if (latest && latest.id !== head.id) {
          throw new Refusal(
            409,
            "newer_revision",
            `a newer revision exists (revision ${latest.seq}); review that comparison instead`,
          );
        }
      }

      if (supersedesId !== null) {
        const [prev] = await tx
          .select({ id: schema.reviewDecisions.id })
          .from(schema.reviewDecisions)
          .where(and(eq(schema.reviewDecisions.id, supersedesId), eq(schema.reviewDecisions.changeRecordId, changeId)));
        if (!prev) throw new Refusal(400, "invalid_supersedes", "supersedesId is not a decision of this change");
      }

      // The unique indexes on supersedes_id (and on the first decision per change)
      // reject a decision based on anything but the current latest one.
      const [inserted] = await tx
        .insert(schema.reviewDecisions)
        .values({ changeRecordId: changeId, decision: body.decision, note, reviewer, supersedesId, headRevisionId: head.id })
        .returning();
      return inserted;
    });
    return Response.json(toRecord(row), { status: 201 });
  } catch (e) {
    if (e instanceof Refusal) return apiError(e.status, e.code, e.message);
    if (pgCode(e) === "23505") {
      return apiError(409, "decision_conflict", "someone else decided first, reload to see their decision");
    }
    throw e;
  }
}
