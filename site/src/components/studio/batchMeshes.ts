import { ext, type Settings } from "../../formats/settings.ts";
import { formatForExtension } from "../../formats/registry.ts";
import type { MeshData, Report, Scene } from "../../types.ts";

type Payload = Float32Array | Uint16Array | Uint32Array | Uint8Array;
const payloads = (mesh: MeshData): readonly (Payload | undefined)[] =>
  [mesh.positions, mesh.index, mesh.changedFaces, mesh.changedCuts];

// Require the same requested settings and effective CAD tessellation. Mixed or
// unreported CAD precision is deliberately not eligible for cross-pair reuse.
export function batchMeshScope(baseName: string, headName: string, settings: Settings, report: Report): string | null {
  const base = ext(baseName), head = ext(headName);
  const cad = [base, head].some(extension => formatForExtension(extension)?.group === "cad");
  const bounds = report.error_bounds;
  if (cad && (!bounds?.precisionTier || !Number.isFinite(bounds.tessellationDeflectionMm))) return null;
  return JSON.stringify([base, head, settings.base, settings.head, settings.tolerance, settings.precision ?? null,
    bounds?.precisionTier ?? null, bounds?.tessellationDeflectionMm ?? null, bounds?.significanceThresholdMm ?? null]);
}

function bytes(array: Payload) {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

// A cheap candidate key is not proof of equality. Sampled bytes only narrow
// the search; every candidate still undergoes exact full typed-array comparison.
function candidateKey(mesh: MeshData): string {
  return payloads(mesh).map(array => {
    if (!array) return "-";
    const view = bytes(array);
    const samples = [0, Math.floor(view.length / 4), Math.floor(view.length / 2), Math.floor(3 * view.length / 4), view.length - 1]
      .map(index => view[index] ?? 0);
    return `${array.constructor.name}:${array.byteLength}:${samples.join(",")}`;
  }).join("|");
}

function equalArray(a: Payload | undefined, b: Payload | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.constructor !== b.constructor || a.byteLength !== b.byteLength) return false;
  if (a.byteOffset % 4 === 0 && b.byteOffset % 4 === 0 && a.byteLength % 4 === 0) {
    const x = new Uint32Array(a.buffer, a.byteOffset, a.byteLength / 4);
    const y = new Uint32Array(b.buffer, b.byteOffset, b.byteLength / 4);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  } else {
    const x = bytes(a), y = bytes(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  }
  return true;
}

function equalPayload(a: MeshData, b: MeshData) {
  const left = payloads(a), right = payloads(b);
  return !a.outline && !b.outline && left.every((array, i) => equalArray(array, right[i]));
}

type Pool = { buckets: Map<string, MeshData[]>; known: Set<MeshData> };
const MAX_COMPARE_BYTES = 32 * 1024 * 1024;

// One pool per immutable local batch. Never put a just-read mesh into the pool
// until its whole scene has been processed, and consume each earlier object at
// most once per scene: distinct mesh slots retain their identity.
export class CompletedBatchMeshes {
  private scopes = new Map<string, Pool>();

  reuse(scene: Scene, scope: string | null): Scene {
    if (scope === null) return scene;
    let pool = this.scopes.get(scope);
    if (!pool) this.scopes.set(scope, pool = { buckets: new Map(), known: new Set() });
    const available = new Map<string, MeshData[]>();
    const aliases = new Map<MeshData, MeshData>();
    const incoming = new Set(scene.meshes);
    let remaining = MAX_COMPARE_BYTES;
    let replaced = false;
    const meshes = scene.meshes.map(mesh => {
      if (mesh.outline) return mesh;
      const existing = aliases.get(mesh);
      if (existing) return existing;
      const key = candidateKey(mesh);
      let bucket = available.get(key);
      if (!bucket) available.set(key, bucket = [...(pool.buckets.get(key) ?? [])]);
      // Bound collision work. Missing an optimization is always safe.
      const size = payloads(mesh).reduce((sum, array) => sum + (array?.byteLength ?? 0), 0);
      const match = bucket.slice(0, 8).findIndex(candidate => {
        if (candidate !== mesh && incoming.has(candidate)) return false;
        if (size > remaining) return false;
        remaining -= size;
        return equalPayload(mesh, candidate);
      });
      const result = match < 0 ? mesh : bucket[match];
      if (match >= 0) {
        bucket[match] = bucket[bucket.length - 1];
        bucket.pop();
      }
      aliases.set(mesh, result);
      replaced ||= result !== mesh;
      return result;
    });
    for (const mesh of meshes) {
      if (mesh.outline || pool.known.has(mesh)) continue;
      pool.known.add(mesh);
      const key = candidateKey(mesh);
      const bucket = pool.buckets.get(key);
      if (bucket) bucket.push(mesh);
      else pool.buckets.set(key, [mesh]);
    }
    return replaced ? { ...scene, meshes } : scene;
  }
}
