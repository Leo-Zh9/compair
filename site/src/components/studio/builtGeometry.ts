import { BufferAttribute, BufferGeometry } from "three";
import { sharpEdges } from "../../lib/edges.ts";
import { markedGeometry } from "../../lib/marks.ts";
import type { MeshData, Scene } from "../../types.ts";

export interface BuiltGeometry {
  mesh: BufferGeometry;
  edges: BufferGeometry;
  marked: boolean;
}

function build(m: MeshData): BuiltGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", new BufferAttribute(m.positions, 3));
  const sequential =
    m.positions.length === m.index.length * 3 &&
    m.index.every((v, idx) => v === idx);
  if (!sequential) g.setIndex(new BufferAttribute(m.index, 1));
  g.computeVertexNormals();

  let finalGeo: BufferGeometry = g;
  let edgeSource: BufferGeometry = g;

  const marked = !!m.changedFaces; // with no face marked, the change is on the other side only
  if (marked) {
    const { geometry, hot } = markedGeometry(g, m);
    finalGeo = geometry;
    // Unchanged faces first, then the changed ones, so that each kind has its own material.
    const order = new Uint32Array(hot.length * 3);
    let n = 0;
    for (const changed of [false, true]) {
      const start = n;
      hot.forEach((h, i) => {
        if (!!h === changed) for (let k = 0; k < 3; k++) order[n++] = 3 * i + k;
      });
      geometry.addGroup(start, n - start, Number(changed));
    }
    geometry.setIndex(new BufferAttribute(order, 1));
    if (m.changedCuts) edgeSource = g;
    else {
      g.dispose();
      edgeSource = finalGeo;
    }
  }

  finalGeo.computeBoundingSphere();
  finalGeo.computeBoundingBox();
  const edges = new BufferGeometry().setAttribute("position",
    new BufferAttribute(sharpEdges(edgeSource.getAttribute("position").array, edgeSource.index?.array ?? null, 34), 3));
  if (edgeSource !== finalGeo) edgeSource.dispose();

  return { mesh: finalGeo, edges, marked };
}

const ready = new WeakMap<Scene, BuiltGeometry[]>();
const STEP = 12; // ms of work before the page may draw again

/** Builds the surfaces and edges of a model in short steps, so that the page keeps moving while it loads. */
export async function prepareGeometries(scenes: Scene[], signal: AbortSignal, onPart?: (part: number) => void) {
  let until = performance.now() + STEP;
  for (const scene of scenes) {
    if (scene.flat || ready.has(scene)) continue;
    const built: BuiltGeometry[] = [];
    for (const mesh of scene.meshes) {
      if (performance.now() > until) {
        await new Promise((next) => setTimeout(next));
        signal.throwIfAborted();
        onPart?.(built.length / scene.meshes.length);
        until = performance.now() + STEP;
      }
      built.push(build(mesh));
    }
    ready.set(scene, built);
  }
}

export function geometriesOf(scene: Scene) {
  let built = ready.get(scene);
  if (!built) ready.set(scene, (built = scene.meshes.map(build)));
  return built;
}

/** Frees what the graphics card holds. A model that opens again gives it back from the same arrays. */
export function disposeGeometries(built: BuiltGeometry[]) {
  for (const { mesh, edges } of built) {
    mesh.dispose();
    edges.dispose();
  }
}
