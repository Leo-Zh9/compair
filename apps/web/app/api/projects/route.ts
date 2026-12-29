import { schema } from "@compair/db";
import type { CreateProjectRequest, CreateProjectResponse } from "@/lib/contracts";
import { listProjects } from "@/lib/data";
import { db, pgCode } from "@/lib/db";
import { apiError, readJson } from "@/lib/http";

export async function GET() {
  return Response.json(await listProjects());
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function POST(req: Request) {
  const body = await readJson<CreateProjectRequest>(req);
  const slug = body?.slug?.trim() ?? "";
  const name = body?.name?.trim() ?? "";
  if (!SLUG.test(slug)) {
    return apiError(400, "invalid_slug", "slug must be lowercase letters, digits and dashes (max 63)");
  }
  if (!name || name.length > 200) return apiError(400, "invalid_name", "name is required (max 200 characters)");
  try {
    const [p] = await db().insert(schema.projects).values({ slug, name }).returning({ id: schema.projects.id });
    return Response.json({ id: p.id, slug } satisfies CreateProjectResponse, { status: 201 });
  } catch (e) {
    if (pgCode(e) === "23505") return apiError(409, "slug_taken", `a project with slug "${slug}" already exists`);
    throw e;
  }
}
