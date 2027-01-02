// Load public samples or compare local files in a cancellable browser worker.

import type { Parsed } from "./approx/diff.ts";
import { resolveOcctParams, type PrecisionTier, type TessellationParams } from "./approx/flatten.ts";
import { adaptivePrecision, budget, counted, deviceBudget, MB, reserveCadBudget } from "./formats/budget.ts";
import { buffersOf, createWatchdog, together } from "./formats/limits.ts";
import { sizeError } from "./formats/registry.ts";
import { trueType } from "./formats/trueType.ts";
import { damagedStep } from "./formats/step/damagedStep.ts";
import { defaults, type Settings, type Unit } from "./formats/settings.ts";
import {
  decidePairSplitMode,
  defResultMapBuffers,
  isAbortError,
  runLptWorkerPool,
  runTwoPhaseSplitCompare,
  type SplittablePlan,
} from "./formats/step/stepPool.ts";
import type { DefMeshResult } from "./formats/step/stepSplit.ts";
import { unpack } from "./lib/packed.ts";
import { asset, VENDOR } from "./lib/paths.ts";
import type { Report, Scene, Side } from "./types.ts";

// Reserve 25% of plan.kernel for main-thread/diff headroom while chooseWorkerPlan
// enforces the be21b8c-measured 29 MiB base + 30 MiB per additional worker budget.
const POOL_MEMORY_BUDGET_SHARE = 0.75;

class BudgetOverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetOverError";
  }
}

type CompareOutput = {
  report: Report;
  scene: Scene;
  fits?: { side: Side; unit: Unit };
  timing: { readMs: number; diffMs: number };
};

async function get(url: string, signal?: AbortSignal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${r.status} for ${url}`);
  return r;
}

export async function loadSample(name: string, signal?: AbortSignal, onBytes?: (more: number) => void): Promise<{ scene: Scene; report: Report }> {
  const read = async (file: string) => {
    const response = await get(asset(`/samples/${name}/${file}`), signal);
    return new Response(response.body?.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, to) {
        onBytes?.(chunk.length);
        to.enqueue(chunk);
      },
    })));
  };
  const [sceneJson, reportJson, bin] = await Promise.all([
    read("scene.json").then((r) => r.json()),
    read("report.json").then((r) => r.json()),
    read("geometry.bin").then((r) => r.arrayBuffer()),
  ]);
  signal?.throwIfAborted();
  const scene: Scene = {
    pairs: sceneJson.pairs,
    registration: sceneJson.registration,
    meshes: unpack(sceneJson.meshes, bin),
    base: sceneJson.base,
    head: sceneJson.head,
  };
  return { scene, report: { mode: "exact", ...reportJson } };
}

const asked = new Map<string, Promise<unknown>>();
let kernel: Promise<WebAssembly.Module | undefined> | undefined;
let kernelReady = false;
const needsKernel = (names: string[]) => names.some((name) => /\.(ste?p|ige?s|brep|fcstd)$/i.test(name));
const isStepPair = (names: string[]) => names.every((name) => /\.ste?p$/i.test(name));
// Get the code of the reader before it is needed: its worker, and the CAD kernel (3 MB) or the DWG reader (1.4 MB)
// for files that need it.
// A download that fails counts as finished. The comparison asks again and says so.
export function prepareReader(names: string[]) {
  const files = ["parse-worker.js"];
  if (needsKernel(names)) {
    files.push("occt-import-js.js");
    // Kept here, because a private window does not keep so large a file in its cache.
    // Some browsers have no WebAssembly, or none that compiles a download. The comparison says so.
    kernel ??= (async () => {
      const mod = await WebAssembly.compileStreaming(fetch(VENDOR + "occt-import-js.wasm"));
      kernelReady = true;
      return mod;
    })().catch((error) => void console.warn(error));
  }
  if (names.some((name) => /\.dwg$/i.test(name))) files.push("dwgdxf.js", "dwgdxf_bg.wasm");
  if (names.some((name) => /\.3dm$/i.test(name))) files.push("rhino3dm.min.js", "rhino3dm.wasm");
  if (names.some((name) => /\.ifc$/i.test(name))) files.push("web-ifc-api-iife.js", "web-ifc.wasm");
  for (const file of files)
    if (!asked.has(file)) asked.set(file, fetch(VENDOR + file).then((r) => r.arrayBuffer()).then(() => {}).catch(console.warn));
  return Promise.all([...files.map((file) => asked.get(file)), kernel]);
}

export async function readPair(base: File, head: File, signal: AbortSignal) {
  const error = sizeError(base) || sizeError(head);
  if (error) throw new Error(error);
  const read = async (file: File) => trueType({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  const pair = await Promise.all([read(base), read(head)]);
  signal.throwIfAborted();
  for (const { name, bytes } of pair) { // the limit of what it holds can be lower
    const error = sizeError({ name, size: bytes.length });
    if (error) throw new Error(error);
  }
  return pair;
}

export function comparisonDevice() {
  const { deviceMemory: memory, maxTouchPoints: touches, vendor: maker } = navigator as Navigator & { deviceMemory?: number };
  return { memory, touches, touch: matchMedia("(pointer: coarse)").matches, apple: /Apple/.test(maker) };
}

export async function compareFiles(
  [base, head]: Awaited<ReturnType<typeof readPair>>,
  progress: (message: string) => void,
  settings: Settings = defaults,
  signal?: AbortSignal,
  residentBytes = 0,
) {
  signal?.throwIfAborted();
  const { hardwareConcurrency: cores } = navigator;
  const device = comparisonDevice();
  const oldCounted = counted(base), nowCounted = counted(head);
  const originalPlan = budget(oldCounted, nowCounted, device);
  if (originalPlan?.refuse !== undefined) throw new Error(originalPlan.refuse);
  const mode = settings.precision ?? "standard";
  const resolved = mode === "auto"
    ? adaptivePrecision(oldCounted, nowCounted, originalPlan, { mode })
    : { tier: mode, params: resolveOcctParams(mode) };
  const plan = reserveCadBudget(oldCounted, nowCounted, device, originalPlan, residentBytes);
  if (plan?.refuse !== undefined) throw new Error(plan.refuse);
  const resolvedSettings: Settings = { ...settings, precision: resolved.tier };
  const totalBytes = base.bytes.length + head.bytes.length;
  const anyCad = needsKernel([base.name, head.name]);
  // Two FreeCAD files are read by one reader, which takes the shapes that both have only once.
  const bothCad = needsKernel([base.name]) && needsKernel([head.name]) && ![base, head].every(({ name }) => /\.fcstd$/i.test(name));
  const headroomRatio =
    originalPlan?.kernel !== undefined
      ? originalPlan.kernel / Math.max(1, Math.max(oldCounted.kernel, nowCounted.kernel))
      : undefined;
  const limit = plan && { bytes: plan.kernel * MB, said: [plan.stopped("old"), plan.stopped("new")] as [string, string] };
  const vendor = new URL(VENDOR, location.href).href;

  return new Promise<CompareOutput>((resolve, reject) => {
    let settled = false;
    const activeWorkers = new Set<Worker>();
    const internalAbort = new AbortController();
    const brep = [base, head].every(({ name }) => /\.brep$/i.test(name));
    let reading = brep; // the kernel never ends on some damaged BREP files

    const spawnWorker = () => {
      const w = new Worker(VENDOR + "parse-worker.js");
      activeWorkers.add(w);
      return w;
    };
    const killWorker = (w?: Worker) => {
      if (!w) return;
      activeWorkers.delete(w);
      w.terminate();
    };

    const watchdog = createWatchdog({
      bytes: totalBytes,
      cad: anyCad,
      onTimeout: () =>
        done(
          reading
            ? "The BREP files could not be read in time. One of them may be damaged. Export it again."
            : "Comparison timed out. Try a smaller model.",
        ),
    });

    const cancel = () => done("Comparison cancelled.");
    signal?.addEventListener("abort", cancel, { once: true });

    function done(error?: string | Error) {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", cancel);
      watchdog.stop();
      internalAbort.abort();
      for (const w of activeWorkers) w.terminate();
      activeWorkers.clear();
      if (error) reject(typeof error === "string" ? new Error(error) : error);
    }

    const handleProgress = (text: string) => {
      if (settled) return;
      watchdog.touch();
      reading &&= text.startsWith("Reading");
      progress(text);
    };

    const runUnsplit = (compiledKernel?: WebAssembly.Module) => {
      if (settled) return;
      const both = bothCad && together(totalBytes, cores, !!plan?.both, brep || deviceBudget(device).small);
      const worker = spawnWorker();
      // The helper reads the new file while the worker reads the old one. It starts here and not in the worker,
      // because a worker that is busy cannot start another.
      const helper = both ? spawnWorker() : undefined;

      worker.onmessage = ({ data }) => {
        if (settled) return;
        if (data.heartbeat) {
          watchdog.touch();
          return;
        }
        if (data.progress) {
          handleProgress(data.progress);
          return;
        }
        if (data.over) return done(data.over); // the kernel would go on without the memory, so it ends here
        if (data.alone) {
          watchdog.touch(); // it begins to read the new file now
          return killWorker(helper);
        }
        if (!data.result) return done(data.error || "Could not read the model.");
        done();
        resolve(data.result);
      };
      worker.onerror = (e) => {
        if (settled) return;
        done(e.message || "Could not start the reader.");
      };
      const pass = (second: { parsed?: Parsed; error?: string }) => {
        if (settled) return;
        watchdog.touch(); // if the helper could not read the file, the worker begins to read it now
        killWorker(helper); // gives its memory back
        worker.postMessage({ second }, second.parsed ? buffersOf(second.parsed) : []);
      };
      if (helper) {
        helper.onmessage = ({ data }) => {
          if (settled) return;
          if (data.heartbeat) {
            watchdog.touch();
            return;
          }
          if (data.over) return done(data.over);
          pass(data);
        };
        helper.onerror = ({ message }) => {
          if (settled) return;
          pass({ error: message });
        };
      }
      try {
        helper?.postMessage({ file: head, unit: settings.head, vendor, kernel: compiledKernel, limit, occtParams: resolved.params });
        worker.postMessage(
          { base, head, settings: resolvedSettings, vendor, kernel: compiledKernel, helped: both, limit },
          [base.bytes.buffer, head.bytes.buffer],
        );
      } catch (error) {
        done((error as Error).message);
      }
    };

    const runSplitDefs = async (
      side: Side,
      planSide: SplittablePlan,
      defIds: string[],
      occtParams: TessellationParams,
      workerCount: number,
      compiledKernel: WebAssembly.Module | undefined,
      labelPrefix: string,
      poolSignal: AbortSignal,
    ): Promise<{ results: Map<string, DefMeshResult>; full: boolean }> => {
      const defById = new Map(planSide.definitions.map((d) => [d.defId, d]));
      const jobs = defIds.map((id) => defById.get(id)!).filter(Boolean);
      const slots = new Map<number, Worker>();
      let fullAny = false;

      const runJob = (
        def: SplittablePlan["definitions"][number],
        slot: number,
        jobSignal: AbortSignal,
      ) =>
        new Promise<DefMeshResult>((res, rej) => {
          if (settled || jobSignal.aborted) {
            const err = new Error("Comparison cancelled.");
            err.name = "AbortError";
            rej(err);
            return;
          }
          let w = slots.get(slot);
          if (!w) {
            w = spawnWorker();
            slots.set(slot, w);
          }
          const cleanup = () => {
            w!.removeEventListener("message", onMessage);
            w!.removeEventListener("error", onError);
            jobSignal.removeEventListener("abort", onAbort);
          };
          const onAbort = () => {
            cleanup();
            const err = new Error("Comparison cancelled.");
            err.name = "AbortError";
            rej(err);
          };
          const onError = (e: ErrorEvent) => {
            cleanup();
            rej(new Error(e.message || `Reader error on STEP part ${def.name || def.defId}.`));
          };
          const onMessage = ({ data }: MessageEvent) => {
            if (settled) {
              cleanup();
              return;
            }
            if (data.heartbeat) {
              watchdog.touch();
              return;
            }
            if (data.over) {
              cleanup();
              rej(new BudgetOverError(data.over));
              return;
            }
            if (data.splitError) {
              cleanup();
              rej(new Error(data.splitError));
              return;
            }
            if (data.splitResult && data.splitResult.defId === def.defId) {
              cleanup();
              if (data.splitResult.full) fullAny = true;
              res({ defId: def.defId, meshes: data.splitResult.meshes });
            }
          };
          w.addEventListener("message", onMessage);
          w.addEventListener("error", onError);
          jobSignal.addEventListener("abort", onAbort, { once: true });
          // Clone definition bytes before transfer so Pass 2 can still re-tessellate flagged defs.
          const bytesCopy = def.stepBytes.slice();
          w.postMessage(
            {
              splitDef: {
                defId: def.defId,
                bytes: bytesCopy,
                occtParams,
                vendor,
                kernel: compiledKernel,
                limit,
                side,
                name: def.name,
              },
            },
            [bytesCopy.buffer],
          );
        });

      const list = await runLptWorkerPool(jobs, workerCount, runJob, {
        signal: poolSignal,
        costOf: (def) => def.faceCount * 1024 + def.byteSize,
        onProgress: ({ done: completed, total }) => {
          if (settled || total === 0) return;
          handleProgress(`${labelPrefix} (${completed}/${total} parts)…`);
        },
        onDisposeSlot: (slot) => {
          const w = slots.get(slot);
          if (w) {
            killWorker(w);
            slots.delete(slot);
          }
        },
        onCleanup: () => {
          for (const w of slots.values()) killWorker(w);
          slots.clear();
        },
      });

      const results = new Map<string, DefMeshResult>();
      for (const item of list) results.set(item.defId, item);
      return { results, full: fullAny };
    };

    const runSplitPipeline = async (
      decision: Extract<ReturnType<typeof decidePairSplitMode>, { mode: "split" }>,
      compiledKernel: WebAssembly.Module | undefined,
      baseDamaged: string | undefined,
      headDamaged: string | undefined,
    ) => {
      const readStart = performance.now();
      let baseFull = false;
      let headFull = false;
      let pass1Base: Map<string, DefMeshResult>;
      let pass1Head: Map<string, DefMeshResult>;

      try {
        const baseOut = await runSplitDefs(
          "base",
          decision.basePlan,
          decision.basePlan.lptOrder,
          resolved.params,
          decision.workerPlan.workers,
          compiledKernel,
          "Reading old revision",
          internalAbort.signal,
        );
        if (settled) return;
        baseFull = baseOut.full;
        pass1Base = baseOut.results;

        const headOut = await runSplitDefs(
          "head",
          decision.headPlan,
          decision.headPlan.lptOrder,
          resolved.params,
          decision.workerPlan.workers,
          compiledKernel,
          "Reading new revision",
          internalAbort.signal,
        );
        if (settled) return;
        headFull = headOut.full;
        pass1Head = headOut.results;
      } catch (error) {
        if (settled || isAbortError(error)) return;
        if (error instanceof BudgetOverError) {
          done(error.message);
          return;
        }
        // Symmetrically fall back to unsplit for BOTH files (raw bytes were never transferred).
        console.warn("STEP split pool failed; falling back to unsplit comparison:", error);
        watchdog.touch();
        runUnsplit(compiledKernel);
        return;
      }

      const readMs = Math.max(0, performance.now() - readStart);
      const compareWorker = spawnWorker();

      const waitCompare = (expectedKind: "pass1" | "pass2", waitSignal?: AbortSignal) =>
        new Promise<CompareOutput>((res, rej) => {
          const cleanup = () => {
            compareWorker.removeEventListener("message", onMessage);
            compareWorker.removeEventListener("error", onError);
            waitSignal?.removeEventListener("abort", onAbort);
          };
          const onAbort = () => {
            cleanup();
            const reason = waitSignal?.reason;
            rej(reason instanceof Error ? reason : Object.assign(new Error("Comparison cancelled."), { name: "AbortError" }));
          };
          const onError = (e: ErrorEvent) => {
            cleanup();
            rej(new Error(e.message || "Could not compare split STEP files."));
          };
          const onMessage = ({ data }: MessageEvent) => {
            if (settled) {
              cleanup();
              return;
            }
            if (data.heartbeat) {
              watchdog.touch();
              return;
            }
            if (data.progress) {
              handleProgress(data.progress);
              return;
            }
            if (data.over) {
              cleanup();
              rej(new BudgetOverError(data.over));
              return;
            }
            if (expectedKind === "pass2" && data.refineError) {
              cleanup();
              rej(new Error(data.refineError));
              return;
            }
            if (data.error) {
              cleanup();
              rej(new Error(data.error));
              return;
            }
            if (data.result) {
              cleanup();
              res(data.result);
            }
          };
          if (waitSignal?.aborted) {
            onAbort();
            return;
          }
          compareWorker.addEventListener("message", onMessage);
          compareWorker.addEventListener("error", onError);
          waitSignal?.addEventListener("abort", onAbort, { once: true });
        });

      try {
        const finalOut = await runTwoPhaseSplitCompare<CompareOutput>({
          basePlan: decision.basePlan,
          headPlan: decision.headPlan,
          pass1Tier: resolved.tier,
          headroomRatio,
          signal: internalAbort.signal,
          onStage: handleProgress,
          shouldRefine: () => {
            const remainingMs = watchdog.startedAt + watchdog.ceilingMs - Date.now();
            return remainingMs >= 30_000;
          },
          runPass1: async () => {
            const promise = waitCompare("pass1", internalAbort.signal);
            const transfers = [
              ...defResultMapBuffers(pass1Base),
              ...defResultMapBuffers(pass1Head),
              base.bytes.buffer,
              head.bytes.buffer,
            ];
            compareWorker.postMessage(
              {
                compareSplit: {
                  base,
                  head,
                  basePlan: decision.basePlan,
                  headPlan: decision.headPlan,
                  baseResults: [...pass1Base.entries()],
                  headResults: [...pass1Head.entries()],
                  settings: resolvedSettings,
                  vendor,
                  kernel: compiledKernel,
                  limit,
                  precisionTier: resolved.tier,
                  mixedDeflection: false,
                  fullBase: baseFull,
                  fullHead: headFull,
                  baseDamaged,
                  headDamaged,
                  readMs,
                },
              },
              [...new Set(transfers)],
            );
            const out = await promise;
            return { baseResults: pass1Base, headResults: pass1Head, out };
          },
          tessellateSubset: async (side, defIds, params, _tier, jobSignal) => {
            const remainingMs = watchdog.startedAt + watchdog.ceilingMs - Date.now();
            const timeoutMs = Math.min(remainingMs - 5_000, watchdog.idleMs - 5_000);
            if (remainingMs < 15_000 || timeoutMs <= 0) {
              throw new Error("Pass-2 refinement timed out.");
            }
            watchdog.touch();
            // Dedicated Pass-2 timeout strictly below outer idle/ceiling watchdog so Pass-1 is preserved on timeout.
            const pass2Abort = new AbortController();
            const timer = setTimeout(() => pass2Abort.abort(new Error("Pass-2 refinement timed out.")), timeoutMs);
            const onOuterAbort = () => pass2Abort.abort(jobSignal?.reason);
            jobSignal?.addEventListener("abort", onOuterAbort, { once: true });
            try {
              const planSide = side === "base" ? decision.basePlan : decision.headPlan;
              const label = side === "base" ? "Refining old revision" : "Refining new revision";
              const out = await runSplitDefs(
                side,
                planSide,
                defIds,
                params,
                decision.workerPlan.workers,
                compiledKernel,
                label,
                pass2Abort.signal,
              );
              return out.results;
            } catch (error) {
              if (!internalAbort.signal.aborted && pass2Abort.signal.aborted) {
                throw new Error("Pass-2 refinement timed out.");
              }
              throw error;
            } finally {
              clearTimeout(timer);
              jobSignal?.removeEventListener("abort", onOuterAbort);
            }
          },
          compareRefined: async (_mergedBase, _mergedHead, meta) => {
            const remainingMs = watchdog.startedAt + watchdog.ceilingMs - Date.now();
            const timeoutMs = Math.min(remainingMs - 5_000, watchdog.idleMs - 5_000);
            if (remainingMs < 15_000 || timeoutMs <= 0) {
              throw new Error("Pass-2 refinement timed out.");
            }
            watchdog.touch();
            const pass2Abort = new AbortController();
            const timer = setTimeout(() => {
              killWorker(compareWorker);
              pass2Abort.abort(new Error("Pass-2 refinement timed out."));
            }, timeoutMs);
            const onOuterAbort = () => pass2Abort.abort(internalAbort.signal.reason);
            internalAbort.signal.addEventListener("abort", onOuterAbort, { once: true });
            try {
              const promise = waitCompare("pass2", pass2Abort.signal);
              const transfers = [
                ...defResultMapBuffers(meta.baseOverrides),
                ...defResultMapBuffers(meta.headOverrides),
              ];
              compareWorker.postMessage(
                {
                  refineSplit: {
                    baseOverrides: [...meta.baseOverrides.entries()],
                    headOverrides: [...meta.headOverrides.entries()],
                    effectiveDeflection: meta.effectiveDeflection,
                    effectiveTier: meta.effectiveTier,
                    mixedDeflection: meta.mixedDeflection,
                  },
                },
                [...new Set(transfers)],
              );
              return await promise;
            } catch (error) {
              if (!internalAbort.signal.aborted && pass2Abort.signal.aborted) {
                throw new Error("Pass-2 refinement timed out.");
              }
              throw error;
            } finally {
              clearTimeout(timer);
              internalAbort.signal.removeEventListener("abort", onOuterAbort);
            }
          },
        });

        if (settled) return;
        done();
        resolve({
          report: finalOut.report,
          scene: finalOut.scene,
          fits: finalOut.fits,
          timing: finalOut.timing,
        });
      } catch (error) {
        if (settled) return;
        if (error instanceof BudgetOverError) {
          done(error.message);
          return;
        }
        done(error instanceof Error ? error.message : "Could not compare split STEP files.");
      }
    };

    const start = (compiledKernel?: WebAssembly.Module) => {
      if (settled) return;
      if (isStepPair([base.name, head.name])) {
        let baseDamaged: string | undefined;
        let headDamaged: string | undefined;
        try {
          baseDamaged = damagedStep(base.bytes);
          headDamaged = damagedStep(head.bytes);
        } catch (error) {
          done(error instanceof Error ? error : String(error));
          return;
        }
        handleProgress("Planning STEP split…");
        const poolMemoryBudgetMb =
          plan?.kernel !== undefined ? Math.floor(plan.kernel * POOL_MEMORY_BUDGET_SHARE) : undefined;
        const decision = decidePairSplitMode(base.bytes, head.bytes, {
          cores,
          warm: kernelReady || Boolean(compiledKernel),
          ...(poolMemoryBudgetMb !== undefined ? { memoryBudgetMb: poolMemoryBudgetMb } : {}),
        });
        if (decision.mode === "split") {
          void runSplitPipeline(decision, compiledKernel, baseDamaged, headDamaged);
          return;
        }
      }
      runUnsplit(compiledKernel);
    };

    // Without the kernel the worker gets its own.
    Promise.resolve(anyCad ? kernel : undefined)
      .then((mod) => {
        if (mod) kernelReady = true;
        start(mod);
      })
      .catch((error) => {
        console.warn(error);
        start();
      })
      .catch((error) => done((error as Error).message));
  });
}
