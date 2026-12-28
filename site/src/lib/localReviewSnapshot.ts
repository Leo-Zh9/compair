// Local-only immutable source snapshots. Browser vault and portable packages
// use the same validation and report-bound decision reconciliation.
import { ext, kind, validate, type Settings } from "../formats/settings.ts";
import { PRIORITY, type Report, type Scene } from "../types.ts";
import { decisionDigest, decisionScope, type DecisionScope } from "./reviewDecisionStore.ts";
import type { Decisions } from "./review.ts";

export const SNAPSHOT_MAX_BYTES = 100 * 1024 * 1024;
export const SNAPSHOT_VERSION = 1;
const VERSION = SNAPSHOT_VERSION;
const HASH = /^[a-f0-9]{64}$/;
const MAX_DECISIONS = 1024;

export type RequestedSettings = Settings & { precision: NonNullable<Settings["precision"]> };
export type Pin = { name: string; extension: string; size: number; sha256: string; type: string; lastModified: number };
type SavedDecisions = { scope: string; decisions: Decisions };
export type Pair = { settings: RequestedSettings; resolvedPrecision: string | null;
  thresholdMm: number | null; snapshot: SavedDecisions | null };
export type ReviewSnapshot = { version: 1; title: string; createdAt: number; files: Pin[]; pairs: Pair[]; bytes: number };
export type ReviewSnapshotInput = {
  title: string; files: readonly File[];
  pairs: readonly { settings: RequestedSettings; report: Report; scene: Scene; decisions: Decisions }[];
};
export type OpenedReviewSnapshot = {
  files: File[]; settings: RequestedSettings[];
  decisionsFor: (revisionIndex: number, scope: DecisionScope | null) => Decisions | null;
};
export type Code = "unavailable" | "invalid" | "capacity" | "quota" | "missing" | "corrupt" | "version" | "aborted";
export class LocalReviewVaultError extends Error {
  constructor(readonly code: Code, message: string) { super(message); this.name = "LocalReviewVaultError"; }
}
export function fail(code: Code, message: string): never { throw new LocalReviewVaultError(code, message); }
export function check(ok: unknown, code: Code, message: string): asserts ok { if (!ok) fail(code, message); }
export function pending(signal?: AbortSignal) { check(!signal?.aborted, "aborted", "Saved comparison operation cancelled."); }
export function snapshotCrypto() {
  try {
    check(globalThis.isSecureContext && globalThis.crypto?.subtle,
      "unavailable", "Secure browser verification is unavailable.");
    return globalThis.crypto;
  } catch { fail("unavailable", "Secure browser verification is unavailable."); }
}
export function object(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x) &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
}
export function exact(x: Record<string, unknown>, keys: string[]) {
  return Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}
export function validName(name: unknown, max = 4096): name is string {
  return typeof name === "string" && name.length > 0 && name.length <= max && !/[\x00-\x1f\x7f]/.test(name);
}
export function fileName(name: unknown): name is string {
  return validName(name) && !/[\\/]/.test(name);
}
function settingsOf(value: unknown, code: Code): RequestedSettings {
  check(object(value) && exact(value, ["base", "head", "tolerance", "precision"]) &&
    typeof value.base === "string" && typeof value.head === "string" && value.precision !== undefined,
    code, "Comparison settings are incomplete.");
  try { validate(value as RequestedSettings); } catch { fail(code, "Comparison settings are invalid."); }
  return { base: value.base, head: value.head, tolerance: value.tolerance, precision: value.precision } as RequestedSettings;
}
function decisionMap(value: unknown, scope?: DecisionScope): Decisions {
  check(object(value) && Object.keys(value).length <= MAX_DECISIONS, "corrupt", "Invalid saved decisions.");
  const decisions: Decisions = {};
  for (const [key, d] of Object.entries(value)) {
    const index = Number(key);
    check(/^(0|[1-9]\d*)$/.test(key) && Number.isSafeInteger(index) && (d === "accepted" || d === "investigate"),
      "corrupt", "Invalid saved decision.");
    if (scope) check(PRIORITY.includes(scope.categories[index]) &&
      !(d === "accepted" && ["geometry_inconclusive", "unresolved_identity"].includes(scope.categories[index])),
      "corrupt", "Saved decision does not match a review row.");
    decisions[index] = d;
  }
  return decisions;
}
function snapshotOf(value: unknown): SavedDecisions | null {
  if (value === null) return null;
  check(object(value) && exact(value, ["scope", "decisions"]) && typeof value.scope === "string" && HASH.test(value.scope),
    "corrupt", "Invalid report scope.");
  return { scope: value.scope, decisions: decisionMap(value.decisions) };
}
export async function digest(blob: Blob) {
  const hash = await decisionDigest(new Uint8Array(await blob.arrayBuffer()));
  check(hash !== null, "unavailable", "Could not verify the saved file.");
  return hash;
}
function pinSource(base: Pin, head: Pin, settings: RequestedSettings) {
  return { kind: "local" as const, base: { sha256: base.sha256, extension: base.extension },
    head: { sha256: head.sha256, extension: head.extension }, settings };
}

// Synchronous metadata validation is shared by local records and portable packages.
export function validateSnapshot(m: unknown): ReviewSnapshot {
  check(object(m), "corrupt", "Saved comparison metadata is damaged.");
  check(m.version === VERSION, "version", "Saved comparison uses an unsupported version.");
  check(exact(m, ["version","title","createdAt","files","pairs","bytes"]) &&
    validName(m.title, 160) && typeof m.createdAt === "number" && Number.isSafeInteger(m.createdAt) && m.createdAt > 0 &&
    Array.isArray(m.files) && m.files.length >= 2 && m.files.length <= 5 && Array.isArray(m.pairs) &&
    m.pairs.length === m.files.length - 1 &&
    Array.from({length:m.files.length}, (_, i) => i).every(i => Object.hasOwn(m.files as unknown[], i)) &&
    Array.from({length:m.pairs.length}, (_, i) => i).every(i => Object.hasOwn(m.pairs as unknown[], i)),
    "corrupt", "Saved comparison metadata is damaged.");
  const files = m.files.map(f => {
    check(object(f) && exact(f, ["name","extension","size","sha256","type","lastModified"]) && fileName(f.name) &&
      typeof f.extension === "string" && f.extension === ext(f.name) && typeof f.size === "number" &&
      Number.isSafeInteger(f.size) && f.size > 0 && typeof f.sha256 === "string" && HASH.test(f.sha256) &&
      typeof f.type === "string" && f.type.length <= 256 && typeof f.lastModified === "number" && Number.isSafeInteger(f.lastModified),
      "corrupt", "Saved file metadata is damaged.");
    try { kind(f.name); } catch { fail("corrupt", "Saved file format is unsupported."); }
    return {name:f.name, extension:f.extension, size:f.size, sha256:f.sha256, type:f.type, lastModified:f.lastModified} as Pin;
  });
  check(files.every(f => kind(f.name) === kind(files[0].name)), "corrupt", "Saved file formats differ.");
  check(m.bytes === files.reduce((sum, f) => sum + f.size, 0) && m.bytes <= SNAPSHOT_MAX_BYTES,
    "corrupt", "Saved comparison size is invalid.");
  const pairs = m.pairs.map(p => {
    check(object(p) && exact(p, ["settings","resolvedPrecision","thresholdMm","snapshot"]) &&
      (p.resolvedPrecision === null || typeof p.resolvedPrecision === "string" && ["ultra","high","standard","coarse"].includes(p.resolvedPrecision)) &&
      (p.thresholdMm === null || typeof p.thresholdMm === "number" && Number.isFinite(p.thresholdMm) && p.thresholdMm >= 0),
      "corrupt", "Saved pair metadata is damaged.");
    return { settings: settingsOf(p.settings, "corrupt"), resolvedPrecision: p.resolvedPrecision,
      thresholdMm: p.thresholdMm, snapshot: snapshotOf(p.snapshot) } as Pair;
  });
  return {version: VERSION, title: m.title, createdAt: m.createdAt, files, pairs, bytes: m.bytes};
}
export function checkSnapshotBlobs(snapshot: ReviewSnapshot, blobs: unknown[]): asserts blobs is Blob[] {
  check(blobs.length === snapshot.files.length, "corrupt", "Saved file is missing or damaged.");
  for (let i=0; i<snapshot.files.length; i++) {
    const blob=blobs[i], file=snapshot.files[i];
    check(blob instanceof Blob && blob.size === file.size && blob.type === file.type,
      "corrupt", "Saved file is missing or damaged.");
  }
}
export async function buildReviewSnapshot(input: ReviewSnapshotInput, signal?: AbortSignal) {
  snapshotCrypto();
  pending(signal);
  const title = input.title.trim(), files = [...input.files];
  // Snapshot comparison provenance before hashing yields. Geometry buffers are
  // deliberately omitted: scope identity only consumes report/occurrence data.
  const comparisons = input.pairs.map(p => ({
    settings: settingsOf(p.settings, "invalid"), report: structuredClone(p.report),
    scene: structuredClone({...p.scene, meshes: []}), decisions: decisionMap(p.decisions) }));
  check(validName(title, 160) && files.length >= 2 && files.length <= 5 && comparisons.length === files.length - 1 &&
    files.every(f => f instanceof File && fileName(f.name) && f.size > 0 && f.type.length <= 256 && Number.isSafeInteger(f.lastModified)), "invalid", "Choose a complete local comparison.");
  const bytes = files.reduce((sum, f) => sum + f.size, 0);
  check(bytes <= SNAPSHOT_MAX_BYTES, "capacity", "Saved comparisons are limited to 100 MiB.");
  try { check(files.every(f => kind(f.name) === kind(files[0].name)), "invalid", "Choose matching file families."); }
  catch { fail("invalid", "Choose supported matching file formats."); }
  const pins: Pin[] = [];
  for (const file of files) {
    pending(signal);
    pins.push({ name: file.name, extension: ext(file.name), size: file.size, sha256: await digest(file), type: file.type, lastModified: file.lastModified });
  }
  const pairs: Pair[] = [];
  for (let i = 0; i < comparisons.length; i++) {
    pending(signal);
    const {settings, report, scene, decisions} = comparisons[i];
    const scope = await decisionScope(pinSource(pins[0], pins[i + 1], settings), report, scene);
    // Empty decisions can be saved even if the report is too large to scope;
    // nonempty ones must never be silently lost.
    check(scope || !Object.keys(decisions).length, "invalid", "Cannot verify this review's decisions.");
    pairs.push({ settings, resolvedPrecision: report.error_bounds?.precisionTier ?? null,
      thresholdMm: report.error_bounds?.significanceThresholdMm ?? report.threshold_mm ?? null,
      snapshot: scope ? { scope: scope.key, decisions: decisionMap(decisions, scope) } : null });
  }
  pending(signal);
  const snapshot: ReviewSnapshot = {version: VERSION, title, createdAt: Date.now(), files: pins, pairs, bytes};
  const blobs=files.map(f => f.slice(0,f.size,f.type));
  validateSnapshot(snapshot);
  checkSnapshotBlobs(snapshot,blobs);
  return {snapshot,blobs};
}

export async function openReviewSnapshot(snapshot: ReviewSnapshot, blobs: Blob[], signal?: AbortSignal): Promise<OpenedReviewSnapshot> {
  snapshotCrypto();
  checkSnapshotBlobs(snapshot,blobs);
  for (let i=0;i<blobs.length;i++) {
    pending(signal);
    check(await digest(blobs[i]) === snapshot.files[i].sha256, "corrupt", "Saved file bytes changed.");
  }
  pending(signal);
  return {
    files: blobs.map((blob,i) => new File([blob], snapshot.files[i].name, {type:snapshot.files[i].type,lastModified:snapshot.files[i].lastModified})),
    settings: snapshot.pairs.map(p => ({...p.settings})),
    decisionsFor(index, scope) {
      check(Number.isSafeInteger(index) && index >= 0 && index < snapshot.pairs.length, "invalid", "Invalid revision.");
      const pair=snapshot.pairs[index];
      if (!pair.snapshot || !scope || scope.key !== pair.snapshot.scope) return null;
      return decisionMap(pair.snapshot.decisions,scope);
    },
  };
}
