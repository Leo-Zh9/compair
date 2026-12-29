import { schema } from "@compair/db";
import type { CreateAssemblyRequest, CreateAssemblyResponse } from "@/lib/contracts";
import { getProject } from "@/lib/data";
import { db, pgCode } from "@/lib/db";
import { apiError, readJson } from "@/lib/http";

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const project = await getProject(slug);
  if (!project) return apiError(404, "project_not_found", `no project "${slug}"`);
  const body = await readJson<CreateAssemblyRequest>(req);
  const name = body?.name?.trim() ?? "";
  if (!name || name.length > 200) return apiError(400, "invalid_name", "name is required (max 200 characters)");
  try {
    const [a] = await db()
      .insert(schema.assemblies)
      .values({ projectId: project.id, name })
      .returning({ id: schema.assemblies.id });
    return Response.json({ id: a.id, projectSlug: slug } satisfies CreateAssemblyResponse, { status: 201 });
  } catch (e) {
    if (pgCode(e) === "23505") return apiError(409, "name_taken", `assembly "${name}" already exists in this project`);
    throw e;
  }
}
