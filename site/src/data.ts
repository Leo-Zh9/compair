// Load public samples or compare local files in a cancellable browser worker.

import { sizeError } from "./formats/limits.ts";
import { defaults, type Settings } from "./formats/settings.ts";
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
  const scene: Scene = {
    pairs: sceneJson.pairs,
    registration: sceneJson.registration,
    meshes,
    base: sceneJson.base,
    head: sceneJson.head,
  };
  return { scene, report: { mode: "exact", ...reportJson } };
}

export async function readPair(base: File, head: File, signal: AbortSignal) {
  const error = sizeError(base) || sizeError(head);
  if (error) throw new Error(error);
  const read = async (file: File) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const pair = await Promise.all([read(base), read(head)]);
  signal.throwIfAborted();
  return pair;
}

export async function compareFiles(
  [base, head]: Awaited<ReturnType<typeof readPair>>,
  progress: (message: string) => void,
  settings: Settings = defaults,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  return new Promise<{ report: Report; scene: Scene; timing: { readMs: number; diffMs: number } }>(
    (resolve, reject) => {
      const worker = new Worker(VENDOR + "parse-worker.js");
      const timer = setTimeout(() => done("Comparison timed out. Try a smaller model."), 120000);
      const cancel = () => done("Comparison cancelled.");
      signal?.addEventListener("abort", cancel, { once: true });
      function done(error?: string) {
        signal?.removeEventListener("abort", cancel);
        clearTimeout(timer);
        worker.terminate();
        if (error) reject(new Error(error));
      }
      worker.onmessage = ({ data }) => {
        if (data.progress) return progress(data.progress);
        if (!data.result) return done(data.error || "Could not read the model.");
        done();
        resolve(data.result);
      };
      worker.onerror = (e) => done(e.message || "Could not start the reader.");
      worker.postMessage({ base, head, settings, vendor: new URL(VENDOR, location.href).href }, [
        base.bytes.buffer,
        head.bytes.buffer,
      ]);
    },
  );
}
