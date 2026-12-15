import { blobs } from "@/lib/storage";
import { apiError } from "@/lib/http";

// Meshes are addressed by content hash, so a response never goes stale.
export async function GET(_req: Request, ctx: { params: Promise<{ sha: string }> }) {
  const { sha } = await ctx.params;
  if (!/^[0-9a-f]{64}$/.test(sha)) return apiError(400, "invalid_sha", "mesh id must be a sha256 hex digest");
  const blob = await blobs().open(`glb/${sha}`);
  if (!blob) return apiError(404, "mesh_not_found", "no mesh with that hash");
  return new Response(blob.body, {
    headers: {
      "content-type": "model/gltf-binary",
      "content-length": String(blob.size),
      "cache-control": "public, max-age=31536000, immutable",
      etag: `"${sha}"`,
    },
  });
}
