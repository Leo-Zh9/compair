// Load public samples or compare local files in a cancellable browser worker.

import type { Parsed } from "./approx/diff.ts";
import { beforeClick, buffersOf, sizeError, timeLimit, together } from "./formats/limits.ts";
import { defaults, type Settings, type Unit } from "./formats/settings.ts";
import { asset, VENDOR } from "./lib/paths.ts";
import type { MeshData, Report, Scene, Side } from "./types.ts";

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

const asked = new Map<string, Promise<unknown>>();
let kernel: Promise<WebAssembly.Module | undefined> | undefined;
const needsKernel = (names: string[]) => names.some((name) => /\.(ste?p|ige?s|brep)$/i.test(name));
// Get the code of the reader before it is needed: its worker, and the CAD kernel (3 MB) for files that need it.
// A download that fails counts as finished. The comparison asks again and says so.
export function prepareReader(names: string[]) {
  const files = ["parse-worker.js"];
  if (needsKernel(names)) {
    files.push("occt-import-js.js");
    // Kept here, because a private window does not keep so large a file in its cache.
    // Some browsers have no WebAssembly, or none that compiles a download. The comparison says so.
    kernel ??= (async () => WebAssembly.compileStreaming(fetch(VENDOR + "occt-import-js.wasm")))().catch((error) => void console.warn(error));
  }
  for (const file of files)
    if (!asked.has(file)) asked.set(file, fetch(VENDOR + file).then((r) => r.arrayBuffer()).then(() => {}).catch(console.warn));
  return Promise.all([...files.map((file) => asked.get(file)), kernel]);
}

export async function readPair(base: File, head: File, signal: AbortSignal) {
  const error = sizeError(base) || sizeError(head);
  if (error) throw new Error(error);
  const read = async (file: File) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const pair = await Promise.all([read(base), read(head)]);
  signal.throwIfAborted();
  return pair;
}

type Pair = Awaited<ReturnType<typeof readPair>>;
type Compared = { report: Report; scene: Scene; fits?: { side: Side; unit: Unit }; timing: { readMs: number; diffMs: number } };

function twoReaders(names: string[], bytes: number, fits = together) {
  const { hardwareConcurrency: cores, deviceMemory: memory, maxTouchPoints: touches } = navigator as Navigator & { deviceMemory?: number };
  return names.every((name) => needsKernel([name])) && fits(bytes, { cores, memory, touches, touch: matchMedia("(pointer: coarse)").matches });
}

// Start the workers of a comparison. With two readers they read at once, and compare when they get the settings.
function start([base, head]: Pair) {
  const vendor = new URL(VENDOR, location.href).href, names = [base.name, head.name], bytes = base.bytes.length + head.bytes.length;
  const both = twoReaders(names, bytes);
  const worker = new Worker(VENDOR + "parse-worker.js");
  // The helper reads the new file while the worker reads the old one. It starts here and not in the worker,
  // because a worker that is busy cannot start another.
  const helper = both ? new Worker(VENDOR + "parse-worker.js") : undefined;
  let progress: ((message: string) => void) | undefined, end: (end: { result?: Compared; error?: string }) => void;
  const ended = new Promise<{ result?: Compared; error?: string }>((resolve) => (end = resolve));
  // Files that were read and wait for the click have as much time. Then they give their memory back.
  const limit = () => setTimeout(() => done({ error: "Comparison timed out. Try a smaller model." }), timeLimit(bytes, needsKernel(names)));
  let timer = limit();
  function done(how: Parameters<typeof end>[0]) {
    clearTimeout(timer);
    worker.terminate();
    helper?.terminate();
    end(how);
  }
  worker.onmessage = ({ data }) => {
    if (data.progress) return progress?.(data.progress);
    if (data.alone) return helper?.terminate();
    if (data.failed && progress) return; // the comparison says why
    done(data.result ? data : { error: data.error || "Could not read the model." });
  };
  worker.onerror = (e) => done({ error: e.message || "Could not start the reader." });
  const pass = (second: { parsed?: Parsed; error?: string }) => {
    helper!.terminate(); // gives its memory back
    worker.postMessage({ second }, second.parsed ? buffersOf(second.parsed) : []);
  };
  if (helper) {
    helper.onmessage = ({ data }) => pass(data);
    helper.onerror = ({ message }) => pass({ error: message });
  }
  const send = (kernel?: WebAssembly.Module) => {
    helper?.postMessage({ file: head, side: "head", vendor, kernel });
    worker.postMessage({ base, head, vendor, kernel, helped: both }, [base.bytes.buffer, head.bytes.buffer]);
  };
  // Without the kernel the worker gets its own.
  Promise.resolve(needsKernel(names) ? kernel : undefined).then(send).catch((error) => {
    console.warn(error);
    send();
  }).catch((error) => done({ error: (error as Error).message }));
  return {
    ended,
    stop: () => done({ error: "Comparison cancelled." }),
    compare(settings: Settings, tell: (message: string) => void) {
      progress = tell;
      clearTimeout(timer);
      timer = limit();
      for (const each of [worker, helper]) each?.postMessage({ settings });
      return ended;
    },
  };
}

// The pair that is being read before the click on Compare.
let ahead: { pair?: string; work?: ReturnType<typeof start>; stop: () => void } | undefined;
const pairKey = (files: { name: string }[], ids: string[]) => JSON.stringify([files.map((file) => file.name), ids]);

// Two large files take seconds to read. Start while the person looks at the window. Returns how to stop.
// If it fails, nothing is said: the click reads the files again and says what is wrong.
export function readAhead(base: File, head: File) {
  const names = [base.name, head.name];
  if (!globalThis.crypto?.subtle || !twoReaders(names, base.size + head.size, beforeClick)) return;
  const controller = new AbortController();
  const mine: NonNullable<typeof ahead> = { stop: () => { controller.abort(); mine.work?.stop(); } };
  const drop = () => {
    if (ahead !== mine) return; // a comparison has it
    ahead = undefined;
    mine.stop();
  };
  ahead?.stop();
  ahead = mine;
  void (async () => {
    await prepareReader(names);
    const files = await readPair(base, head, controller.signal);
    const ids = await fingerprints(files);
    controller.signal.throwIfAborted();
    mine.pair = pairKey(files, ids!);
    mine.work = start(files);
    await mine.work.ended;
  })().catch((error) => {
    if (!controller.signal.aborted) console.warn(error);
  }).then(drop);
  return drop;
}

// Names the content of a file. It needs a secure page.
export async function fingerprints(files: Pair) {
  if (!globalThis.crypto?.subtle) return null;
  return Promise.all(files.map(async ({ bytes }) => {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join("");
  }));
}

export async function compareFiles(
  files: Pair,
  progress: (message: string) => void,
  settings: Settings = defaults,
  signal?: AbortSignal,
  ids?: string[] | null,
) {
  signal?.throwIfAborted();
  // What was read before the click counts only if the files on the disk are still the same.
  const early = ahead;
  ahead = undefined;
  const same = !!ids && early?.pair === pairKey(files, ids);
  if (!same) early?.stop();
  const work = (same && early?.work) || start(files);
  signal?.addEventListener("abort", work.stop, { once: true });
  const { result, error } = await work.compare(settings, progress);
  signal?.removeEventListener("abort", work.stop);
  if (!result) throw new Error(error);
  return result;
}
