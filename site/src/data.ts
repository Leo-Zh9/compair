// Loading precomputed samples, and running the approximate diff on dropped files.

import { approximateDiff } from "./approx/diff.ts";
import { flatten, OCCT_PARAMS } from "./approx/flatten.ts";
import type { OcctMesh, OcctNode } from "./approx/flatten.ts";
import { asset, VENDOR } from "./lib/paths.ts";
import type { MeshData, Report, Scene } from "./types.ts";

interface PackedMesh {
  v: number;
  i: number;
  po: number;
  io: number;
  u16: boolean;
}

async function get(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  return r;
}

export async function loadSample(name: string): Promise<{ scene: Scene; report: Report }> {
  const dir = asset(`/samples/${name}/`);
  const [sceneJson, reportJson, bin] = await Promise.all([
    get(dir + "scene.json").then((r) => r.json()),
    get(dir + "report.json").then((r) => r.json()),
    get(dir + "geometry.bin").then((r) => r.arrayBuffer()),
  ]);
  const meshes: MeshData[] = (sceneJson.meshes as PackedMesh[]).map((m) => ({
    positions: new Float32Array(bin, m.po, m.v * 3),
    index: m.u16 ? new Uint16Array(bin, m.io, m.i) : new Uint32Array(bin, m.io, m.i),
  }));
  const scene: Scene = { pairs: sceneJson.pairs, registration: sceneJson.registration, meshes, base: sceneJson.base, head: sceneJson.head };
  return { scene, report: { mode: "exact", ...reportJson } };
}

interface WorkerResult {
  ok: boolean;
  error?: string;
  root?: OcctNode;
  meshes?: OcctMesh[];
}

// One worker per file, so the two files are read in parallel. Each loads the
// WebAssembly STEP reader on first use; the browser caches it after that.
function parseInWorker(file: File): Promise<{ root: OcctNode; meshes: OcctMesh[] }> {
  return new Promise((resolve, reject) => {
    const w = new Worker(VENDOR + "parse-worker.js");
    w.onmessage = (e: MessageEvent<WorkerResult>) => {
      w.terminate();
      if (e.data.ok && e.data.root && e.data.meshes) resolve({ root: e.data.root, meshes: e.data.meshes });
      else reject(new Error(e.data.error || "could not read the file"));
    };
    w.onerror = (e) => {
      w.terminate();
      reject(new Error(e.message || "the STEP reader failed to load"));
    };
    file.arrayBuffer().then(
      (buf) =>
        w.postMessage(
          { buffer: buf, params: OCCT_PARAMS, vendor: new URL(VENDOR, location.href).href },
          [buf],
        ),
      reject,
    );
  });
}

export async function compareFiles(baseFile: File, headFile: File, progress: (msg: string) => void) {
  progress("Loading the STEP reader and reading both files…");
  const t0 = performance.now();
  const [b, h] = await Promise.all([parseInWorker(baseFile), parseInWorker(headFile)]);
  const parsed = performance.now();
  progress("Comparing…");
  // let the message paint before the diff blocks the main thread
  await new Promise((r) => setTimeout(r, 30));
  const baseParsed = flatten(b.root, b.meshes);
  const headParsed = flatten(h.root, h.meshes);
  if (!baseParsed.parts.length || !headParsed.parts.length) {
    throw new Error("one of the files has no solids or surfaces to compare");
  }
  const out = approximateDiff(baseParsed, headParsed);
  const done = performance.now();
  return { ...out, timing: { readMs: parsed - t0, diffMs: done - parsed } };
}
