// Account-free, explicit opt-in storage. This module never opens a network
// connection, writes URLs, requests persistence or touches the decision cache.
// UI callers must supply the currently installed source/report and cancel
// superseded requests; a matching current DecisionScope is required on restore.
import { ext, kind, validate, type Settings } from "../formats/settings.ts";
import { PRIORITY, type Report, type Scene } from "../types.ts";
import { decisionDigest, decisionScope, type DecisionScope } from "./reviewDecisionStore.ts";
import type { Decisions } from "./review.ts";

export const LOCAL_VAULT_DB = "compair-local-reviews";
export const LOCAL_VAULT_STORE = "sessions";
export const LOCAL_VAULT_LIMITS = Object.freeze({ sessions: 10, bytes: 100 * 1024 * 1024 });
const VERSION = 1;
const ID = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_DECISIONS = 1024;

type RequestedSettings = Settings & { precision: NonNullable<Settings["precision"]> };
type Pin = { name: string; extension: string; size: number; sha256: string; type: string; lastModified: number };
type SavedDecisions = { scope: string; decisions: Decisions };
type Pair = { settings: RequestedSettings; resolvedPrecision: string | null;
  thresholdMm: number | null; snapshot: SavedDecisions | null };
type Manifest = { version: 1; id: string; title: string; createdAt: number; files: Pin[]; pairs: Pair[]; bytes: number };
type Record_ = { id: string; manifest: Manifest; manifestSha256: string; blobs: Blob[] };
export type LocalReviewSummary = Pick<Manifest, "id" | "title" | "createdAt" | "bytes"> & { fileCount: number };
export type LocalReviewSave = {
  consent: true; title: string; files: readonly File[];
  pairs: readonly { settings: RequestedSettings; report: Report; scene: Scene; decisions: Decisions }[];
};
export type OpenedLocalReview = {
  summary: LocalReviewSummary; files: File[]; settings: RequestedSettings[];
  decisionsFor: (revisionIndex: number, scope: DecisionScope | null) => Decisions | null;
};
type Code = "unavailable" | "invalid" | "capacity" | "quota" | "missing" | "corrupt" | "version" | "aborted";
export class LocalReviewVaultError extends Error {
  constructor(readonly code: Code, message: string) { super(message); this.name = "LocalReviewVaultError"; }
}
function fail(code: Code, message: string): never { throw new LocalReviewVaultError(code, message); }
function check(ok: unknown, code: Code, message: string): asserts ok { if (!ok) fail(code, message); }
function pending(signal?: AbortSignal) { check(!signal?.aborted, "aborted", "Saved comparison operation cancelled."); }
function localCrypto() {
  try {
    check(globalThis.isSecureContext && globalThis.crypto?.subtle && globalThis.indexedDB,
      "unavailable", "Secure browser storage is unavailable.");
    return globalThis.crypto;
  } catch { fail("unavailable", "Secure browser storage is unavailable."); }
}
function object(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x) &&
    (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
}
function exact(x: Record<string, unknown>, keys: string[]) {
  return Object.keys(x).length === keys.length && keys.every(k => Object.hasOwn(x, k));
}
function validName(name: unknown, max = 4096): name is string {
  return typeof name === "string" && name.length > 0 && name.length <= max && !/[\x00-\x1f\x7f]/.test(name);
}
function fileName(name: unknown): name is string {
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
async function digest(blob: Blob) {
  const hash = await decisionDigest(new Uint8Array(await blob.arrayBuffer()));
  check(hash !== null, "unavailable", "Could not verify the saved file.");
  return hash;
}
async function manifestDigest(m: Manifest) {
  const h = await decisionDigest(new TextEncoder().encode(JSON.stringify(m)));
  check(h !== null, "unavailable", "Could not verify the saved comparison.");
  return h;
}
function pinSource(base: Pin, head: Pin, settings: RequestedSettings) {
  return { kind: "local" as const, base: { sha256: base.sha256, extension: base.extension },
    head: { sha256: head.sha256, extension: head.extension }, settings };
}

function summary(m: Manifest): LocalReviewSummary {
  return { id: m.id, title: m.title, createdAt: m.createdAt, bytes: m.bytes, fileCount: m.files.length };
}
// Structural validation is synchronous so capacity checks and writes can share
// one serialized transaction. Byte verification follows on open.
function recordOf(raw: unknown): Record_ {
  check(object(raw) && exact(raw, ["id", "manifest", "manifestSha256", "blobs"]) &&
    typeof raw.id === "string" && ID.test(raw.id) && typeof raw.manifestSha256 === "string" && HASH.test(raw.manifestSha256) &&
    object(raw.manifest) && Array.isArray(raw.blobs), "corrupt", "Saved comparison is damaged.");
  const m = raw.manifest;
  check(m.version === VERSION, "version", "Saved comparison uses an unsupported version.");
  check(exact(m, ["version","id","title","createdAt","files","pairs","bytes"]) && m.id === raw.id &&
    validName(m.title, 160) && typeof m.createdAt === "number" && Number.isSafeInteger(m.createdAt) && m.createdAt > 0 &&
    Array.isArray(m.files) && m.files.length >= 2 && m.files.length <= 5 && Array.isArray(m.pairs) &&
    m.pairs.length === m.files.length - 1 && raw.blobs.length === m.files.length &&
    Array.from({length:m.files.length}, (_, i) => i).every(i => Object.hasOwn(m.files as unknown[], i) &&
      Object.hasOwn(raw.blobs as unknown[], i)) &&
    Array.from({length:m.pairs.length}, (_, i) => i).every(i => Object.hasOwn(m.pairs as unknown[], i)),
    "corrupt", "Saved comparison metadata is damaged.");
  const files = m.files.map((f, i) => {
    check(object(f) && exact(f, ["name","extension","size","sha256","type","lastModified"]) && fileName(f.name) &&
      typeof f.extension === "string" && f.extension === ext(f.name) && typeof f.size === "number" &&
      Number.isSafeInteger(f.size) && f.size > 0 && typeof f.sha256 === "string" && HASH.test(f.sha256) &&
      typeof f.type === "string" && f.type.length <= 256 && typeof f.lastModified === "number" && Number.isSafeInteger(f.lastModified),
      "corrupt", "Saved file metadata is damaged.");
    try { kind(f.name); } catch { fail("corrupt", "Saved file format is unsupported."); }
    const blob = (raw.blobs as unknown[])[i];
    check(blob instanceof Blob && blob.size === f.size && blob.type === f.type, "corrupt", "Saved file is missing or damaged.");
    return f as Pin;
  });
  check(files.every(f => kind(f.name) === kind(files[0].name)), "corrupt", "Saved file formats differ.");
  check(m.bytes === files.reduce((sum, f) => sum + f.size, 0) && m.bytes <= LOCAL_VAULT_LIMITS.bytes,
    "corrupt", "Saved comparison size is invalid.");
  const pairs = m.pairs.map(p => {
    check(object(p) && exact(p, ["settings","resolvedPrecision","thresholdMm","snapshot"]) &&
      (p.resolvedPrecision === null || typeof p.resolvedPrecision === "string" && ["ultra","high","standard","coarse"].includes(p.resolvedPrecision)) &&
      (p.thresholdMm === null || typeof p.thresholdMm === "number" && Number.isFinite(p.thresholdMm) && p.thresholdMm >= 0),
      "corrupt", "Saved pair metadata is damaged.");
    return { settings: settingsOf(p.settings, "corrupt"), resolvedPrecision: p.resolvedPrecision,
      thresholdMm: p.thresholdMm, snapshot: snapshotOf(p.snapshot) } as Pair;
  });
  return { id: raw.id, manifest: {version: VERSION, id: raw.id, title: m.title, createdAt: m.createdAt,
    files, pairs, bytes: m.bytes}, manifestSha256: raw.manifestSha256, blobs: raw.blobs as Blob[] };
}
function database(): Promise<IDBDatabase> {
  // Keep deletion available if WebCrypto is unavailable but IDB still works.
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(LOCAL_VAULT_DB, VERSION); }
    catch { reject(new LocalReviewVaultError("unavailable", "Saved review storage is unavailable.")); return; }
    let finished = false;
    const unavailable = () => { finished = true; reject(new LocalReviewVaultError("unavailable", "Saved review storage is unavailable.")); };
    request.onupgradeneeded = event => {
      if (event.oldVersion !== 0) { request.transaction?.abort(); return; }
      if (!request.result.objectStoreNames.contains(LOCAL_VAULT_STORE))
        request.result.createObjectStore(LOCAL_VAULT_STORE, { keyPath: "id" });
    };
    request.onerror = () => { finished = true; reject(new LocalReviewVaultError(request.error?.name === "VersionError" ? "version" : "unavailable", "Saved review storage cannot be opened.")); };
    request.onblocked = unavailable;
    request.onsuccess = () => {
      const db = request.result;
      if (finished) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}
async function transaction<T>(mode: IDBTransactionMode,
  operation: (store: IDBObjectStore, done: (value: T) => void, abort: (error: unknown) => void) => void,
  signal?: AbortSignal): Promise<T> {
  pending(signal);
  const db = await database();
  try {
    pending(signal);
    return await new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = db.transaction(LOCAL_VAULT_STORE, mode); }
      catch { reject(new LocalReviewVaultError("unavailable", "Saved review storage transaction is unavailable.")); return; }
      let result: T, error: unknown;
      const abort = (cause: unknown) => {
        error ??= cause instanceof LocalReviewVaultError ? cause :
          new LocalReviewVaultError(cause instanceof DOMException && cause.name === "QuotaExceededError" ?
            "quota" : "unavailable", "Saved comparison storage transaction failed.");
        try { tx.abort(); }
        catch (abortError) {
          // A committing or finished transaction cannot be rolled back. Its
          // terminal event settles the operation; preserve the first cause.
          if (abortError instanceof DOMException && abortError.name === "InvalidStateError") return;
          error = new LocalReviewVaultError("unavailable", "Could not abort saved comparison storage.");
          cleanup();
          reject(error);
        }
      };
      const cancel = () => abort(new LocalReviewVaultError("aborted", "Saved comparison operation cancelled."));
      signal?.addEventListener("abort", cancel, { once: true });
      const cleanup = () => signal?.removeEventListener("abort", cancel);
      tx.oncomplete = () => { cleanup(); resolve(result); };
      tx.onabort = () => { cleanup(); reject(error ?? new LocalReviewVaultError(tx.error?.name === "QuotaExceededError" ?
        "quota" : "unavailable", "Saved comparison storage transaction failed.")); };
      if (signal?.aborted) { cancel(); return; }
      try { operation(tx.objectStore(LOCAL_VAULT_STORE), v => { result = v; }, abort); }
      catch (e) { abort(e); }
    });
  } finally { db.close(); }
}

export async function saveLocalReview(input: LocalReviewSave, signal?: AbortSignal): Promise<LocalReviewSummary> {
  const crypto = localCrypto();
  check(input.consent === true, "invalid", "Explicit local storage consent is required.");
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
  check(bytes <= LOCAL_VAULT_LIMITS.bytes, "capacity", "Saved comparisons are limited to 100 MiB.");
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
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const manifest: Manifest = { version: VERSION, id, title, createdAt: Date.now(), files: pins, pairs, bytes };
  const stored: Record_ = { id, manifest, manifestSha256: await manifestDigest(manifest),
    blobs: files.map(f => f.slice(0, f.size, f.type)) };
  recordOf(stored);
  return transaction("readwrite", (store, done, abort) => {
    const request = store.getAll();
    request.onsuccess = () => {
      try {
        pending(signal);
        const records = request.result.map(recordOf);
        check(records.length < LOCAL_VAULT_LIMITS.sessions &&
          records.reduce((sum, r) => sum + r.manifest.bytes, bytes) <= LOCAL_VAULT_LIMITS.bytes,
          "capacity", "Saved comparison limit reached. Delete a saved comparison first.");
        const add = store.add(stored); // never overwrite an existing random ID
        add.onsuccess = () => done(summary(manifest));
        add.onerror = () => abort(new LocalReviewVaultError(add.error?.name === "QuotaExceededError" ? "quota" : "unavailable",
          "Could not save this comparison."));
      } catch (e) { abort(e); }
    };
  }, signal);
}

export async function listLocalReviews(signal?: AbortSignal): Promise<LocalReviewSummary[]> {
  localCrypto();
  const records = await transaction<Record_[]>("readonly", (store, done, abort) => {
    const request = store.getAll();
    request.onsuccess = () => { try { done(request.result.map(recordOf)); } catch (e) { abort(e); } };
  }, signal);
  for (const record of records) {
    pending(signal);
    check(await manifestDigest(record.manifest) === record.manifestSha256, "corrupt", "Saved comparison metadata changed.");
  }
  pending(signal);
  return records.map(r => summary(r.manifest)).sort((a,b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}
function validId(id: string) { check(typeof id === "string" && ID.test(id), "invalid", "Invalid saved comparison link."); }
export async function openLocalReview(id: string, signal?: AbortSignal): Promise<OpenedLocalReview> {
  validId(id);
  localCrypto();
  const raw = await transaction<unknown>("readonly", (store, done) => {
    const request = store.get(id); request.onsuccess = () => done(request.result);
  }, signal);
  check(raw !== undefined, "missing", "Saved comparison is unavailable in this browser.");
  pending(signal);
  const { manifest, manifestSha256, blobs } = recordOf(raw);
  check(manifest.id === id && await manifestDigest(manifest) === manifestSha256, "corrupt", "Saved comparison metadata changed.");
  for (let i = 0; i < blobs.length; i++) {
    pending(signal);
    check(await digest(blobs[i]) === manifest.files[i].sha256, "corrupt", "Saved file bytes changed.");
  }
  pending(signal);
  return { summary: summary(manifest),
    files: blobs.map((blob,i) => new File([blob], manifest.files[i].name, { type: manifest.files[i].type, lastModified: manifest.files[i].lastModified })),
    settings: manifest.pairs.map(p => ({...p.settings})),
    // The caller supplies the actual verified scope of the newly installed comparison.
    decisionsFor(index, scope) {
      check(Number.isSafeInteger(index) && index >= 0 && index < manifest.pairs.length, "invalid", "Invalid revision.");
      const pair = manifest.pairs[index];
      if (!pair.snapshot || !scope || scope.key !== pair.snapshot.scope) return null;
      return decisionMap(pair.snapshot.decisions, scope);
    } };
}
export async function deleteLocalReview(id: string, signal?: AbortSignal) {
  validId(id);
  return transaction<void>("readwrite", (store, done) => {
    const request = store.delete(id); request.onsuccess = () => done(undefined);
  }, signal);
}
export async function clearLocalReviews(signal?: AbortSignal) {
  return transaction<void>("readwrite", (store, done) => {
    const request = store.clear(); request.onsuccess = () => done(undefined);
  }, signal);
}
// Advisory only: the transactional app cap and actual IDB write decide.
export async function estimateLocalReviewStorage(): Promise<{ usage?: number; quota?: number }> {
  try { return await navigator.storage.estimate(); } catch { return {}; }
}
