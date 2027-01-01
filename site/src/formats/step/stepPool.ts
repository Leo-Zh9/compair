// Pure, Node-testable STEP split pool orchestration, strict pair-level mode parity,
// LPT worker scheduling, and selective Pass-2 high-precision refinement.

import { resolveOcctParams, unbroken, type PrecisionTier, type TessellationParams } from "../../approx/flatten.ts";
import type { Report, Scene } from "../../types.ts";
import { PASS2_FALLBACK_MARKER } from "../settings.ts";
import {
  chooseWorkerPlan,
  planStepSplit,
  type DefMesh,
  type DefMeshResult,
  type SplitPlan,
  type WorkerPlan,
  type WorkerPlanOptions,
} from "./stepSplit.ts";

export { PASS2_FALLBACK_MARKER };

export type SplittablePlan = Extract<SplitPlan, { splittable: true }>;

export type PairSplitDecision =
  | {
      mode: "split";
      basePlan: SplittablePlan;
      headPlan: SplittablePlan;
      workerPlan: WorkerPlan;
    }
  | {
      mode: "unsplit";
      reason: string;
    };

export type PoolProgress = {
  done: number;
  total: number;
  active: number;
};

export type LptPoolOptions<TJob> = {
  signal?: AbortSignal;
  costOf?: (job: TJob) => number;
  onProgress?: (progress: PoolProgress) => void;
  onDisposeSlot?: (slot: number) => void | Promise<void>;
  onCleanup?: () => void | Promise<void>;
};

export const MAX_REFINE_DEFS = 20;

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  return (error as { name?: unknown }).name === "AbortError";
}

function abortError(message = "Comparison cancelled."): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

/**
 * Strict pair-level mode parity: BOTH revisions must be safely splittable, AND at least
 * one side must meet the be21b8c crossover criteria under the given worker/memory budget.
 * Otherwise BOTH revisions stay on the unsplit path symmetrically.
 */
export function decidePairSplitMode(
  baseBytes: Uint8Array,
  headBytes: Uint8Array,
  options: WorkerPlanOptions = {},
): PairSplitDecision {
  let basePlan: SplitPlan;
  let headPlan: SplitPlan;
  try {
    basePlan = planStepSplit(baseBytes);
  } catch (error) {
    return { mode: "unsplit", reason: `Old revision split planning failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!basePlan.splittable) {
    return { mode: "unsplit", reason: `Old revision cannot be split: ${basePlan.reason}` };
  }
  try {
    headPlan = planStepSplit(headBytes);
  } catch (error) {
    return { mode: "unsplit", reason: `New revision split planning failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!headPlan.splittable) {
    return { mode: "unsplit", reason: `New revision cannot be split: ${headPlan.reason}` };
  }

  const baseWorker = chooseWorkerPlan(basePlan, options);
  const headWorker = chooseWorkerPlan(headPlan, options);
  if (baseWorker.mode !== "split" && headWorker.mode !== "split") {
    return {
      mode: "unsplit",
      reason: `Neither revision crossed the split threshold (old: ${baseWorker.reason} new: ${headWorker.reason})`,
    };
  }

  const chosen =
    baseWorker.mode === "split" && headWorker.mode === "split"
      ? headWorker.workers >= baseWorker.workers
        ? headWorker
        : baseWorker
      : baseWorker.mode === "split"
        ? baseWorker
        : headWorker;

  return { mode: "split", basePlan, headPlan, workerPlan: chosen };
}

/**
 * Collects unique transferable ArrayBuffers for a single definition tessellation result.
 */
export function defResultBuffers(meshes: readonly DefMesh[]): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const m of meshes) {
    if (m.positions.buffer instanceof ArrayBuffer) seen.add(m.positions.buffer);
    if (m.normals?.buffer instanceof ArrayBuffer) seen.add(m.normals.buffer);
    if (m.index.buffer instanceof ArrayBuffer) seen.add(m.index.buffer);
  }
  return [...seen];
}

/**
 * Collects unique transferable ArrayBuffers across a map of definition results.
 */
export function defResultMapBuffers(results: ReadonlyMap<string, DefMeshResult>): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  for (const entry of results.values()) {
    for (const buf of defResultBuffers(entry.meshes)) seen.add(buf);
  }
  return [...seen];
}

/**
 * Dispatches jobs in descending cost order (LPT) across up to `workerCount` reusable
 * worker slots, reports monotonic progress, propagates abort/failure cleanly, and
 * always disposes all slots in `finally`.
 */
export async function runLptWorkerPool<TJob, TResult>(
  jobs: readonly TJob[],
  workerCount: number,
  runJob: (job: TJob, slot: number, signal: AbortSignal) => Promise<TResult>,
  options: LptPoolOptions<TJob> = {},
): Promise<TResult[]> {
  const { signal, costOf, onProgress, onDisposeSlot, onCleanup } = options;
  if (signal?.aborted) {
    await onCleanup?.();
    throw signal.reason instanceof Error ? signal.reason : abortError();
  }
  if (jobs.length === 0) {
    onProgress?.({ done: 0, total: 0, active: 0 });
    await onCleanup?.();
    return [];
  }

  const slotCount = Math.max(1, Math.min(Math.floor(Number.isFinite(workerCount) ? workerCount : 1), jobs.length));
  const indexed = jobs.map((job, index) => ({ job, index, cost: costOf ? costOf(job) : 0 }));
  if (costOf) {
    indexed.sort((a, b) => b.cost - a.cost || a.index - b.index);
  }

  const results = new Array<TResult>(jobs.length);
  const internal = new AbortController();
  let firstError: unknown;
  let hasError = false;
  let done = 0;
  let active = 0;
  let nextIndex = 0;

  const onExternalAbort = () => {
    internal.abort(signal?.reason instanceof Error ? signal.reason : abortError());
  };
  signal?.addEventListener("abort", onExternalAbort, { once: true });

  const emitProgress = () => {
    onProgress?.({ done, total: indexed.length, active });
  };

  const fail = (error: unknown) => {
    if (!hasError) {
      hasError = true;
      firstError = error;
    }
    if (!internal.signal.aborted) {
      internal.abort(error);
    }
  };

  const workerLoop = async (slot: number) => {
    while (!internal.signal.aborted && !hasError) {
      const idx = nextIndex++;
      if (idx >= indexed.length) return;
      const item = indexed[idx];
      active++;
      emitProgress();
      try {
        const value = await runJob(item.job, slot, internal.signal);
        results[item.index] = value;
        done++;
      } catch (error) {
        fail(error);
        return;
      } finally {
        active--;
        if (!hasError) emitProgress();
      }
    }
  };

  try {
    emitProgress();
    const loops: Promise<void>[] = [];
    for (let slot = 0; slot < slotCount; slot++) loops.push(workerLoop(slot));
    await Promise.all(loops);
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : abortError();
    }
    if (hasError) {
      throw firstError;
    }
    return results;
  } finally {
    signal?.removeEventListener("abort", onExternalAbort);
    const disposals: Promise<unknown>[] = [];
    if (onDisposeSlot) {
      for (let slot = 0; slot < slotCount; slot++) {
        disposals.push(Promise.resolve().then(() => onDisposeSlot(slot)));
      }
    }
    if (onCleanup) disposals.push(Promise.resolve().then(() => onCleanup()));
    if (disposals.length) await Promise.allSettled(disposals);
  }
}

export function nextRefinementTier(pass1Tier: PrecisionTier, headroomRatio?: number): PrecisionTier | undefined {
  if (pass1Tier === "high" || pass1Tier === "ultra") return undefined;
  if (pass1Tier === "coarse") {
    if (headroomRatio !== undefined && headroomRatio < 1.25) return undefined;
    return "standard";
  }
  if (headroomRatio !== undefined && headroomRatio < 1.35) return undefined;
  return "high";
}

// Triangles can be off by the deflection on both sides, so only a part read this finely can be told to differ by `threshold`.
export const readFinely = (tier: PrecisionTier, threshold: number) => 2 * resolveOcctParams(tier).linearDeflection <= threshold;

export type RefinementSelection = {
  targetTier: PrecisionTier | undefined;
  baseDefIds: string[];
  headDefIds: string[];
  matchedPairs: Array<{ baseDefId: string; headDefId: string }>;
  capped: boolean;
  reason: string;
};

function normalizePartName(name: string): string {
  return unbroken(name).trim();
}

/**
 * Identifies the unique SplitDefinition `defId`s associated with flagged
 * `cad_threshold_unverified` remarks or `geometry_inconclusive` changes, and with
 * reshaped parts that Pass 1 read too coarsely to show where they differ.
 * Skips when Pass 1 already ran at `high` or `ultra`. Strictly caps per-side defs.
 */
export function selectRefinementDefs(
  report: Pick<Report, "changes" | "remarks" | "error_bounds">,
  scene: Pick<Scene, "base" | "head" | "pairs">,
  basePlan: SplittablePlan,
  headPlan: SplittablePlan,
  options: { pass1Tier: PrecisionTier; maxDefs?: number; headroomRatio?: number },
): RefinementSelection {
  const empty = (reason: string): RefinementSelection => ({
    targetTier: undefined,
    baseDefIds: [],
    headDefIds: [],
    matchedPairs: [],
    capped: false,
    reason,
  });

  let targetTier = nextRefinementTier(options.pass1Tier, options.headroomRatio);
  if (!targetTier) {
    return empty(
      options.pass1Tier === "high" || options.pass1Tier === "ultra"
        ? `Pass 1 already ran at ${options.pass1Tier} precision.`
        : `Insufficient memory headroom to refine beyond ${options.pass1Tier}.`,
    );
  }

  const inconclusiveChanges = report.changes.filter((c) => c.category === "geometry_inconclusive");
  const unverifiedRemarks = (report.remarks ?? []).filter((r) => r.kind === "cad_threshold_unverified");
  const threshold = report.error_bounds?.significanceThresholdMm ?? Infinity;
  const reshapedChanges = readFinely(options.pass1Tier, threshold) ? [] : report.changes.filter((c) => c.category === "geometry_modified");
  if (reshapedChanges.length) {
    for (let finer: PrecisionTier | undefined = targetTier; finer; finer = nextRefinementTier(finer, options.headroomRatio)) {
      targetTier = finer;
      if (readFinely(finer, threshold)) break;
    }
  }
  if (inconclusiveChanges.length === 0 && unverifiedRemarks.length === 0 && reshapedChanges.length === 0) {
    return empty("No unverified or inconclusive CAD differences.");
  }

  const maxDefs = Math.max(1, Math.floor(options.maxDefs ?? MAX_REFINE_DEFS));
  const validBaseDefs = new Set(basePlan.definitions.map((d) => d.defId));
  const validHeadDefs = new Set(headPlan.definitions.map((d) => d.defId));

  // Resolve exact definition id stamped onto each scene occurrence by stepSplit/flatten/diff.
  // Never fall back to name-based Cartesian products or misaligned occurrence indices.
  const baseOccToDef = (sceneIdx: number): string | undefined => {
    const id = scene.base[sceneIdx]?.defId;
    return id && validBaseDefs.has(id) ? id : undefined;
  };
  const headOccToDef = (sceneIdx: number): string | undefined => {
    const id = scene.head[sceneIdx]?.defId;
    return id && validHeadDefs.has(id) ? id : undefined;
  };

  const headPairByBase = new Map<number, number[]>();
  const basePairByHead = new Map<number, number[]>();
  for (const [bi, hi] of scene.pairs) {
    const hl = headPairByBase.get(bi);
    if (hl) hl.push(hi);
    else headPairByBase.set(bi, [hi]);
    const bl = basePairByHead.get(hi);
    if (bl) bl.push(bi);
    else basePairByHead.set(hi, [bi]);
  }

  const selectedBase = new Set<string>();
  const selectedHead = new Set<string>();
  const pairSeen = new Set<string>();
  const matchedPairs: Array<{ baseDefId: string; headDefId: string }> = [];
  let capped = false;

  const partners = { base: new Map<string, Set<string>>(), head: new Map<string, Set<string>>() };
  const join = (side: "base" | "head", from: string, to: string) =>
    partners[side].set(from, (partners[side].get(from) ?? new Set()).add(to));
  for (const [bi, hi] of scene.pairs) {
    const b = baseOccToDef(bi), h = headOccToDef(hi);
    if (b && h) (join("base", b, h), join("head", h, b));
  }

  // A definition is compared with all its partners, so they are all read again, or none: a fine mesh against a
  // coarse one would seem to be a change.
  const tryAddPair = (baseDefId: string | undefined, headDefId: string | undefined) => {
    if (!baseDefId || !headDefId || pairSeen.has(`${baseDefId}\0${headDefId}`)) return;
    const bases = new Set([baseDefId]), heads = new Set([headDefId]);
    for (let size = 0; size !== bases.size + heads.size; ) {
      size = bases.size + heads.size;
      for (const b of bases) partners.base.get(b)?.forEach((h) => heads.add(h));
      for (const h of heads) partners.head.get(h)?.forEach((b) => bases.add(b));
    }
    if (new Set([...selectedBase, ...bases]).size > maxDefs || new Set([...selectedHead, ...heads]).size > maxDefs) {
      capped = true;
      return;
    }
    const add = (b: string, h: string) => {
      if (pairSeen.has(`${b}\0${h}`)) return;
      pairSeen.add(`${b}\0${h}`);
      matchedPairs.push({ baseDefId: b, headDefId: h });
    };
    add(baseDefId, headDefId);
    for (const b of bases) selectedBase.add(b), partners.base.get(b)?.forEach((h) => add(b, h));
    for (const h of heads) selectedHead.add(h);
  };

  // 1. Prioritize geometry_inconclusive changes, then reshaped parts, using exact paired scene indices.
  for (const change of [...inconclusiveChanges, ...reshapedChanges]) {
    const baseIndices = change.occ.base ?? [];
    const headIndices = change.occ.head ?? [];
    for (const bi of baseIndices) {
      const bd = baseOccToDef(bi);
      if (!bd) continue;
      const pairedHeads = headIndices.length ? headIndices : headPairByBase.get(bi) ?? [];
      for (const hi of pairedHeads) {
        tryAddPair(bd, headOccToDef(hi));
      }
    }
    if (baseIndices.length === 0) {
      for (const hi of headIndices) {
        const hd = headOccToDef(hi);
        if (!hd) continue;
        for (const bi of basePairByHead.get(hi) ?? []) {
          tryAddPair(baseOccToDef(bi), hd);
        }
      }
    }
  }

  // 2. Include pairs matching cad_threshold_unverified remark part names, largest gap first.
  for (const rem of unverifiedRemarks) {
    if (rem.parts?.length) {
      const sortedParts = [...rem.parts].sort((a, b) => (b.mm ?? 0) - (a.mm ?? 0));
      for (const part of sortedParts) {
        const target = normalizePartName(part.name);
        if (!target) continue;
        for (const [bi, hi] of scene.pairs) {
          const bName = normalizePartName(scene.base[bi]?.name ?? "");
          const hName = normalizePartName(scene.head[hi]?.name ?? "");
          if (bName !== target && hName !== target) continue;
          tryAddPair(baseOccToDef(bi), headOccToDef(hi));
        }
      }
    } else {
      // Single-part or unnamed unverified gap: refine paired definitions up to cap.
      for (const [bi, hi] of scene.pairs) {
        tryAddPair(baseOccToDef(bi), headOccToDef(hi));
      }
    }
  }

  if (matchedPairs.length === 0) {
    return empty("Flagged parts could not be mapped to matched split definition pairs.");
  }

  return {
    targetTier,
    baseDefIds: [...selectedBase],
    headDefIds: [...selectedHead],
    matchedPairs,
    capped,
    reason: `Selected ${selectedBase.size} old / ${selectedHead.size} new definitions (${matchedPairs.length} matched pair${matchedPairs.length === 1 ? "" : "s"}) for ${targetTier} refinement${capped ? ` (capped at ${maxDefs} per revision)` : ""}.`,
  };
}

export function appendPass2FallbackNote<T extends Report>(report: T, reason: string): T {
  const note = `${PASS2_FALLBACK_MARKER} (${reason}). Completed Pass-1 results are preserved. Run the exact STEP CLI (compair diff) or GitHub Action for exact verification.`;
  const notes = report.notes ? [...report.notes] : [];
  if (!notes.some((n) => n.includes(PASS2_FALLBACK_MARKER))) notes.push(note);
  return { ...report, notes };
}

export type TwoPhaseCompareResult = {
  report: Report;
  scene: Scene;
  timing: { readMs: number; diffMs: number };
  fits?: unknown;
};

export type RefinementMeta = {
  attempted: boolean;
  applied: boolean;
  targetTier?: PrecisionTier;
  refinedBaseDefs: string[];
  refinedHeadDefs: string[];
  capped: boolean;
  mixed?: boolean;
  reason?: string;
  error?: string;
};

export type TwoPhaseCompareOptions<TOut extends TwoPhaseCompareResult> = {
  basePlan: SplittablePlan;
  headPlan: SplittablePlan;
  pass1Tier: PrecisionTier;
  maxRefineDefs?: number;
  headroomRatio?: number;
  signal?: AbortSignal;
  onStage?: (message: string) => void;
  shouldRefine?: (selection: RefinementSelection) => boolean;
  runPass1: () => Promise<{
    baseResults: Map<string, DefMeshResult>;
    headResults: Map<string, DefMeshResult>;
    out: TOut;
  }>;
  tessellateSubset: (
    side: "base" | "head",
    defIds: string[],
    params: TessellationParams,
    tier: PrecisionTier,
    signal?: AbortSignal,
  ) => Promise<Map<string, DefMeshResult>>;
  compareRefined: (
    baseResults: Map<string, DefMeshResult>,
    headResults: Map<string, DefMeshResult>,
    meta: {
      baseOverrides: Map<string, DefMeshResult>;
      headOverrides: Map<string, DefMeshResult>;
      effectiveDeflection: number;
      effectiveTier: PrecisionTier;
      mixedDeflection: boolean;
    },
  ) => Promise<TOut>;
};

export async function runTwoPhaseSplitCompare<TOut extends TwoPhaseCompareResult>(
  options: TwoPhaseCompareOptions<TOut>,
): Promise<TOut & { phase: "pass1" | "pass2" | "pass1-preserved"; refinement: RefinementMeta }> {
  const {
    basePlan,
    headPlan,
    pass1Tier,
    maxRefineDefs,
    headroomRatio,
    signal,
    onStage,
    shouldRefine,
    runPass1,
    tessellateSubset,
    compareRefined,
  } = options;

  const { baseResults, headResults, out: pass1Out } = await runPass1();
  signal?.throwIfAborted();

  const selection = selectRefinementDefs(pass1Out.report, pass1Out.scene, basePlan, headPlan, {
    pass1Tier,
    maxDefs: maxRefineDefs,
    headroomRatio,
  });

  if (!selection.targetTier || selection.matchedPairs.length === 0) {
    return {
      ...pass1Out,
      phase: "pass1",
      refinement: {
        attempted: false,
        applied: false,
        refinedBaseDefs: [],
        refinedHeadDefs: [],
        capped: selection.capped,
        reason: selection.reason,
      },
    };
  }

  if (shouldRefine && !shouldRefine(selection)) {
    const report = appendPass2FallbackNote(pass1Out.report, "insufficient time or memory headroom");
    return {
      ...pass1Out,
      report,
      phase: "pass1-preserved",
      refinement: {
        attempted: false,
        applied: false,
        targetTier: selection.targetTier,
        refinedBaseDefs: [],
        refinedHeadDefs: [],
        capped: selection.capped,
        reason: "Skipped refinement due to time or memory headroom.",
      },
    };
  }

  const targetTier = selection.targetTier;
  const targetParams = resolveOcctParams(targetTier);
  const pass1Deflection = resolveOcctParams(pass1Tier).linearDeflection;
  const pass2Deflection = targetParams.linearDeflection;

  try {
    onStage?.("Looking closely at the changed parts…");
    const refinedBase = await tessellateSubset("base", selection.baseDefIds, targetParams, targetTier, signal);
    signal?.throwIfAborted();
    const refinedHead = await tessellateSubset("head", selection.headDefIds, targetParams, targetTier, signal);
    signal?.throwIfAborted();

    // Propagate taint to a fixed point across both baseDefId and headDefId edges so no
    // connected definition is ever mixed across Pass-1 and Pass-2 pairs.
    const taintedBase = new Set<string>();
    const taintedHead = new Set<string>();
    for (const { baseDefId, headDefId } of selection.matchedPairs) {
      if (!refinedBase.has(baseDefId) || !refinedHead.has(headDefId)) {
        taintedBase.add(baseDefId);
        taintedHead.add(headDefId);
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const { baseDefId, headDefId } of selection.matchedPairs) {
        if (taintedBase.has(baseDefId) && !taintedHead.has(headDefId)) {
          taintedHead.add(headDefId);
          changed = true;
        }
        if (taintedHead.has(headDefId) && !taintedBase.has(baseDefId)) {
          taintedBase.add(baseDefId);
          changed = true;
        }
      }
    }
    const baseOverrides = new Map<string, DefMeshResult>();
    const headOverrides = new Map<string, DefMeshResult>();
    for (const { baseDefId, headDefId } of selection.matchedPairs) {
      if (taintedBase.has(baseDefId) || taintedHead.has(headDefId)) continue;
      const b = refinedBase.get(baseDefId);
      const h = refinedHead.get(headDefId);
      if (b && h) {
        baseOverrides.set(baseDefId, b);
        headOverrides.set(headDefId, h);
      }
    }

    if (baseOverrides.size === 0 || headOverrides.size === 0) {
      throw new Error("no matched definition pair finished refinement");
    }

    const mergedBase = new Map(baseResults);
    for (const [id, res] of baseOverrides) mergedBase.set(id, res);
    const mergedHead = new Map(headResults);
    for (const [id, res] of headOverrides) mergedHead.set(id, res);

    const allRefined =
      basePlan.definitions.every((d) => baseOverrides.has(d.defId)) &&
      headPlan.definitions.every((d) => headOverrides.has(d.defId));
    const effectiveDeflection = allRefined ? pass2Deflection : Math.max(pass1Deflection, pass2Deflection);
    const effectiveTier = allRefined ? targetTier : pass1Tier;
    const mixedDeflection = !allRefined;

    const pass2Out = await compareRefined(mergedBase, mergedHead, {
      baseOverrides,
      headOverrides,
      effectiveDeflection,
      effectiveTier,
      mixedDeflection,
    });
    signal?.throwIfAborted();

    // Enforce honest error_bounds: never understate the deflection of unrefined parts.
    const patchedReport: Report = pass2Out.report.error_bounds
      ? (() => {
          const { precisionTier: _dropped, ...eb } = pass2Out.report.error_bounds;
          return {
            ...pass2Out.report,
            error_bounds: {
              ...eb,
              tessellationDeflectionMm: Math.max(eb.tessellationDeflectionMm ?? 0, effectiveDeflection),
              ...(allRefined ? { precisionTier: targetTier } : {}),
            },
          };
        })()
      : pass2Out.report;

    if (mixedDeflection) {
      const notes = patchedReport.notes ? [...patchedReport.notes] : [];
      notes.push(
        `${baseOverrides.size} old and ${headOverrides.size} new parts were read again, to within ${pass2Deflection} mm. The others were read to within ${pass1Deflection} mm.`,
      );
      patchedReport.notes = notes;
    }

    return {
      ...pass2Out,
      report: patchedReport,
      phase: "pass2",
      refinement: {
        attempted: true,
        applied: true,
        targetTier,
        refinedBaseDefs: [...baseOverrides.keys()],
        refinedHeadDefs: [...headOverrides.keys()],
        capped: selection.capped,
        mixed: mixedDeflection,
        reason: selection.reason,
      },
    };
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    const report = appendPass2FallbackNote(pass1Out.report, reason);
    return {
      ...pass1Out,
      report,
      phase: "pass1-preserved",
      refinement: {
        attempted: true,
        applied: false,
        targetTier,
        refinedBaseDefs: [],
        refinedHeadDefs: [],
        capped: selection.capped,
        error: reason,
      },
    };
  }
}
