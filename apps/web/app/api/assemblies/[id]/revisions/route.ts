import { schema } from "@compair/db";
import { and, eq, sql } from "drizzle-orm";
import {
  UPLOAD_FILENAME_HEADER,
  UPLOAD_LABEL_HEADER,
  type UploadRevisionResponse,
} from "@/lib/contracts";
import { listRevisions } from "@/lib/data";
import { db } from "@/lib/db";
import { maxUploadBytes } from "@/lib/env";
import { apiError, parseId } from "@/lib/http";
import { blobs } from "@/lib/storage";
import { spool, UploadError } from "@/lib/upload";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (!id) return apiError(400, "invalid_id", "assembly id must be a positive integer");
  return Response.json(await listRevisions(id));
}

function header(req: Request, name: string) {
  const v = req.headers.get(name);
  if (!v) return "";
  try {
    return decodeURIComponent(v).trim();
  } catch {
    return v.trim();
  }
}

// Body: the STEP file bytes. The label and original file name come in headers.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const assemblyId = parseId((await ctx.params).id);
  if (!assemblyId) return apiError(400, "invalid_id", "assembly id must be a positive integer");
  const label = header(req, UPLOAD_LABEL_HEADER);
  const fileName = header(req, UPLOAD_FILENAME_HEADER).slice(0, 255) || null;
  if (!label || label.length > 200) return apiError(400, "invalid_label", "a revision label is required (max 200 characters)");

  const limit = maxUploadBytes();
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    return apiError(413, "too_large", `file exceeds the upload limit of ${limit} bytes`);
  }
  if (!req.body) return apiError(400, "empty", "the uploaded file is empty");

  const [assembly] = await db().select().from(schema.assemblies).where(eq(schema.assemblies.id, assemblyId));
  if (!assembly) return apiError(404, "assembly_not_found", `no assembly ${assemblyId}`);

  let spooled;
  try {
    spooled = await spool(req.body, limit);
  } catch (e) {
    if (e instanceof UploadError) return apiError(e.status, e.code, e.message);
    throw e;
  }

  try {
    const key = `step/${spooled.sha256}`;
    await blobs().putFile(key, spooled.file);
    const sha256 = spooled.sha256;

    const result = await db().transaction(async (tx) => {
      await tx
        .insert(schema.artifacts)
        .values({ kind: "step", sha256, bytes: spooled.bytes, storageKey: key, contentType: "model/step", originalName: fileName })
        .onConflictDoNothing({ target: [schema.artifacts.kind, schema.artifacts.sha256] });
      const [artifact] = await tx
        .select({ id: schema.artifacts.id })
        .from(schema.artifacts)
        .where(and(eq(schema.artifacts.kind, "step"), eq(schema.artifacts.sha256, sha256)));

      // Serialises concurrent uploads to the same assembly so seq allocation cannot collide.
      await tx.execute(sql`select 1 from assemblies where id = ${assemblyId} for update`);
      const [rev] = await tx
        .insert(schema.revisions)
        .values({
          assemblyId,
          seq: sql`(select coalesce(max(seq), 0) + 1 from revisions where assembly_id = ${assemblyId})`,
          label,
          sourceArtifactId: artifact.id,
          status: "importing",
        })
        .returning({ id: schema.revisions.id, seq: schema.revisions.seq });

      await tx.insert(schema.analysisJobs).values({ kind: "extract", revisionId: rev.id, payload: { source_key: key } });
      await tx.insert(schema.outbox).values({
        topic: "compair.revisions",
        key: String(rev.id),
        eventType: "revision.uploaded",
        schemaVersion: 1,
        payload: { revision_id: rev.id, assembly_id: assemblyId, sha256 },
      });
      return { revisionId: rev.id, seq: rev.seq, artifactId: artifact.id };
    });

    return Response.json({ ...result, sha256, bytes: spooled.bytes } satisfies UploadRevisionResponse, { status: 201 });
  } finally {
    await spooled.cleanup();
  }
}
