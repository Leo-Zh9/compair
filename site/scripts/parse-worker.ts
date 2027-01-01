import { compare } from "../src/formats/compare.ts";
import { outlined } from "../src/formats/cuts.ts";
import { buffersOf, patience } from "../src/formats/limits.ts";
import { finalizeCadRead, freshWhenFull, model, readStepDef, type Reader } from "../src/formats/model.ts";
import { defResultBuffers, type SplittablePlan } from "../src/formats/step/stepPool.ts";
import { stitchSplitResults, type DefMesh, type DefMeshResult } from "../src/formats/step/stepSplit.ts";
import { units, type Settings } from "../src/formats/settings.ts";
import { resolveOcctParams, type PrecisionTier, type TessellationParams } from "../src/approx/flatten.ts";
import type { Parsed } from "../src/approx/diff.ts";

// The new file of a pair, when another worker reads it.
let arrive: (from: { parsed?: Parsed; error?: string }) => void;
const other = new Promise<{ parsed?: Parsed; error?: string }>((resolve) => (arrive = resolve));
async function second(wait: number) {
  const silent = new Promise<{ parsed?: Parsed; error?: string }>((resolve) => setTimeout(resolve, wait, { error: "It did not answer." }));
  const { parsed, error } = await Promise.race([other, silent]);
  if (parsed) return parsed;
  self.postMessage({ alone: true }); // the page stops the other worker, which gives its memory back
  throw new Error("The second reader failed. " + error);
}

type LimitCfg = { bytes: number; said: [string, string] };

// Warm reusable CAD kernel loader for split-definition pool workers.
let cachedSplitLoader: { key: string; vendor: string; kernel: WebAssembly.Module | undefined; load: Reader } | undefined;

function createKernelLoader(vendor: string, kernel?: WebAssembly.Module): Reader {
  const load: Reader = freshWhenFull(() => {
    if (!self.occtimportjs) importScripts(vendor + "occt-import-js.js");
    return new Promise((resolve, reject) => {
      // The page has the kernel already, unless its download failed.
      const instantiateWasm = (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) =>
        void WebAssembly.instantiate(kernel as WebAssembly.Module, imports).then(done, reject);
      self.occtimportjs({ locateFile: (file: string) => vendor + file, ...(kernel && { instantiateWasm }) }).then(resolve, reject);
    });
  });
  load.dwg = async () => {
    const library = await import(vendor + "dwgdxf.js");
    await library.default({ module_or_path: vendor + "dwgdxf_bg.wasm" });
    return library.convertDwgToDxfFailsafe;
  };
  load.rhino = () => {
    if (!self.rhino3dm) importScripts(vendor + "rhino3dm.min.js");
    return self.rhino3dm({ locateFile: (file: string) => vendor + file });
  };
  load.ifc = async () => {
    if (!self.WebIFC) importScripts(vendor + "web-ifc-api-iife.js");
    return { api: new self.WebIFC.IfcAPI(), locate: (file: string) => vendor + file };
  };
  load.draco = async () => {
    if (!self.DracoDecoderModule) importScripts(vendor + "draco_decoder.js");
    return self.DracoDecoderModule({ locateFile: (file: string) => vendor + file });
  };
  return load;
}

function getWarmSplitLoader(vendor: string, kernel?: WebAssembly.Module): Reader {
  const key = vendor;
  if (!cachedSplitLoader || cachedSplitLoader.key !== key || cachedSplitLoader.kernel !== kernel) {
    cachedSplitLoader = { key, vendor, kernel, load: createKernelLoader(vendor, kernel) };
  }
  return cachedSplitLoader.load;
}

type SavedSplit = {
  base: { name: string; bytes: Uint8Array };
  head: { name: string; bytes: Uint8Array };
  basePlan: SplittablePlan;
  headPlan: SplittablePlan;
  baseResults: Map<string, DefMeshResult>;
  headResults: Map<string, DefMeshResult>;
  settings: Settings;
  vendor: string;
  kernel?: WebAssembly.Module;
  limit?: LimitCfg;
  fullBase: boolean;
  fullHead: boolean;
  baseDamaged?: string;
  headDamaged?: string;
};

let savedSplit: SavedSplit | undefined;

function collectResultBuffers(result: { scene: { meshes: Array<{ positions: ArrayBufferView; index: ArrayBufferView; changedFaces?: ArrayBufferView; changedCuts?: ArrayBufferView }> } }) {
  return [
    ...new Set(
      result.scene.meshes.flatMap((m) => [
        m.positions.buffer,
        m.index.buffer,
        ...(m.changedFaces ? [m.changedFaces.buffer] : []),
        ...(m.changedCuts ? [m.changedCuts.buffer] : []),
      ]),
    ),
  ];
}

async function runSplitCompare(
  state: SavedSplit,
  occtParams: TessellationParams,
  options: { precisionTier?: PrecisionTier; mixedDeflection?: boolean; keepForRefine?: boolean },
  startedAt: number,
) {
  self.postMessage({ heartbeat: true });
  self.postMessage({ progress: "Stitching assembly geometry…" });
  const baseStitched = stitchSplitResults(state.basePlan, state.baseResults);
  self.postMessage({ heartbeat: true });
  const headStitched = stitchSplitResults(state.headPlan, state.headResults);
  self.postMessage({ heartbeat: true });

  const parsedBase = finalizeCadRead(
    baseStitched.root,
    baseStitched.meshes,
    state.base.bytes,
    "step",
    units[state.settings.base],
    occtParams,
    state.baseDamaged,
    state.fullBase,
  );
  const parsedHead = finalizeCadRead(
    headStitched.root,
    headStitched.meshes,
    state.head.bytes,
    "step",
    units[state.settings.head],
    occtParams,
    state.headDamaged,
    state.fullHead,
  );
  const load = createKernelLoader(state.vendor, state.kernel);
  const compareStart = performance.now();
  const result = await compare(
    state.base,
    state.head,
    load,
    state.settings,
    (progress) => self.postMessage({ progress }),
    undefined,
    {
      preParsed: { base: parsedBase, head: parsedHead },
      precisionTier: options.precisionTier,
      mixedDeflection: options.mixedDeflection,
    },
  );
  outlined(result.scene);
  if (!options.keepForRefine) savedSplit = undefined;
  result.timing = {
    readMs: Math.max(0, compareStart - startedAt),
    diffMs: Math.max(0, performance.now() - compareStart),
  };
  self.postMessage({ result }, collectResultBuffers(result));
}

self.onmessage = async ({ data }) => {
  if (data.second) return arrive(data.second);
  if (data.dispose) {
    cachedSplitLoader = undefined;
    savedSplit = undefined;
    return;
  }

  // Pool worker mode: tessellate one unique STEP definition with a warm reused WASM instance.
  if (data.splitDef) {
    const { defId, bytes, occtParams, vendor, kernel, limit, side, name } = data.splitDef as {
      defId: string;
      bytes: Uint8Array;
      occtParams: TessellationParams;
      vendor: string;
      kernel?: WebAssembly.Module;
      limit?: LimitCfg;
      side: "base" | "head";
      name?: string;
    };
    try {
      const load = getWarmSplitLoader(vendor, kernel);
      if (limit) {
        const idx = side === "head" ? 1 : 0;
        load.limit = {
          bytes: limit.bytes,
          over: () => {
            const said = limit.said[idx];
            self.postMessage({ over: said, defId });
            return said;
          },
        };
      } else {
        delete load.limit;
      }
      const { meshes: rawMeshes, full } = await readStepDef(bytes, load, occtParams, name || `${defId}.step`);
      const meshes: DefMesh[] = rawMeshes.map((m) => ({
        name: m.name || "",
        positions: Float64Array.from(m.attributes.position.array),
        ...(m.attributes.normal?.array ? { normals: Float64Array.from(m.attributes.normal.array) } : {}),
        index: Uint32Array.from(m.index.array),
        ...(m.color ? { color: [...m.color] } : {}),
        ...(m.brep_faces
          ? {
              brep_faces: m.brep_faces.map((f) => ({
                first: f.first,
                last: f.last,
                ...(f.color !== undefined ? { color: f.color ? [...f.color] : f.color } : {}),
              })),
            }
          : {}),
        ...(m.partOf !== undefined ? { partOf: m.partOf } : {}),
      }));
      self.postMessage({ splitResult: { defId, meshes, full } }, defResultBuffers(meshes));
    } catch (error) {
      if (error instanceof Error && error.cause) console.warn(error.cause);
      self.postMessage({ splitError: error instanceof Error ? error.message : "Could not read STEP part.", defId });
    }
    return;
  }

  // Dedicated compare worker mode for split Pass 1 (keeps transferred def results for optional Pass 2).
  if (data.compareSplit) {
    const startedAt = performance.now();
    const {
      base,
      head,
      basePlan,
      headPlan,
      baseResults,
      headResults,
      settings,
      vendor,
      kernel,
      limit,
      precisionTier,
      mixedDeflection,
      fullBase,
      fullHead,
      baseDamaged,
      headDamaged,
      readMs,
    } = data.compareSplit as {
      base: { name: string; bytes: Uint8Array };
      head: { name: string; bytes: Uint8Array };
      basePlan: SplittablePlan;
      headPlan: SplittablePlan;
      baseResults: Array<[string, DefMeshResult]>;
      headResults: Array<[string, DefMeshResult]>;
      settings: Settings;
      vendor: string;
      kernel?: WebAssembly.Module;
      limit?: LimitCfg;
      precisionTier: PrecisionTier;
      mixedDeflection?: boolean;
      fullBase?: boolean;
      fullHead?: boolean;
      baseDamaged?: string;
      headDamaged?: string;
      readMs?: number;
    };
    try {
      savedSplit = {
        base,
        head,
        basePlan,
        headPlan,
        baseResults: new Map(baseResults),
        headResults: new Map(headResults),
        settings,
        vendor,
        kernel,
        limit,
        fullBase: Boolean(fullBase),
        fullHead: Boolean(fullHead),
        baseDamaged,
        headDamaged,
      };
      const occtParams = resolveOcctParams(precisionTier);
      await runSplitCompare(
        savedSplit,
        occtParams,
        { precisionTier, mixedDeflection, keepForRefine: true },
        startedAt - (readMs ?? 0),
      );
    } catch (error) {
      savedSplit = undefined;
      if (error instanceof Error && error.cause) console.warn(error.cause);
      self.postMessage({ error: error instanceof Error ? error.message : "Could not compare split STEP files." });
    }
    return;
  }

  // Dedicated compare worker mode for selective Pass-2 refinement.
  if (data.refineSplit) {
    const startedAt = performance.now();
    const { baseOverrides, headOverrides, effectiveDeflection, effectiveTier, mixedDeflection } = data.refineSplit as {
      baseOverrides: Array<[string, DefMeshResult]>;
      headOverrides: Array<[string, DefMeshResult]>;
      effectiveDeflection: number;
      effectiveTier: PrecisionTier;
      mixedDeflection: boolean;
    };
    try {
      if (!savedSplit) throw new Error("Missing Pass-1 split state for refinement.");
      const mergedBase = new Map(savedSplit.baseResults);
      for (const [id, res] of baseOverrides) mergedBase.set(id, res);
      const mergedHead = new Map(savedSplit.headResults);
      for (const [id, res] of headOverrides) mergedHead.set(id, res);
      const nextState: SavedSplit = { ...savedSplit, baseResults: mergedBase, headResults: mergedHead };
      const occtParams: TessellationParams = {
        ...resolveOcctParams(effectiveTier),
        linearDeflection: effectiveDeflection,
      };
      await runSplitCompare(
        nextState,
        occtParams,
        { precisionTier: mixedDeflection ? undefined : effectiveTier, mixedDeflection, keepForRefine: false },
        startedAt,
      );
    } catch (error) {
      savedSplit = undefined;
      if (error instanceof Error && error.cause) console.warn(error.cause);
      self.postMessage({ refineError: error instanceof Error ? error.message : "Could not refine split STEP files." });
    }
    return;
  }

  const { base, head, settings, vendor, kernel, helped, file, unit, limit, occtParams } = data;
  try {
    const load = createKernelLoader(vendor, kernel);
    // The kernel goes on without the memory that its budget refuses, so the page hears of it at once and ends this worker.
    if (limit)
      load.limit = { bytes: limit.bytes, over: (read) => {
        const said = limit.said[+(read.bytes === (file ?? head).bytes)];
        self.postMessage({ over: said });
        return said;
      } };
    if (file) {
      const parsed = await model(file, unit, load, occtParams);
      return self.postMessage({ parsed }, buffersOf(parsed));
    }
    const ratio = head.bytes.length / base.bytes.length;
    const result = await compare(base, head, load, settings, (progress) => self.postMessage({ progress }),
      helped ? (spent) => second(patience(spent, ratio)) : undefined);
    outlined(result.scene);
    self.postMessage({ result }, collectResultBuffers(result));
  } catch (error) {
    if (error instanceof Error && error.cause) console.warn(error.cause);
    self.postMessage({ error: error instanceof Error ? error.message : "Could not read the files." });
  }
};
