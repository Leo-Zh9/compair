// Account-free, explicit opt-in storage. This module never opens a network
// connection, writes URLs, requests persistence or touches the decision cache.
// Callers must supply the installed source/report, cancel superseded requests,
// and match the actual recomputed DecisionScope before restoring decisions.
import { decisionDigest } from "./reviewDecisionStore.ts";
import { SNAPSHOT_MAX_BYTES, SNAPSHOT_VERSION, LocalReviewVaultError, fail, check, pending, object, exact,
  snapshotCrypto, validateSnapshot, checkSnapshotBlobs, buildReviewSnapshot, openReviewSnapshot,
  type ReviewSnapshot, type ReviewSnapshotInput, type OpenedReviewSnapshot } from "./localReviewSnapshot.ts";
export { LocalReviewVaultError } from "./localReviewSnapshot.ts";

export const LOCAL_VAULT_DB = "compair-local-reviews";
export const LOCAL_VAULT_STORE = "sessions";
export const LOCAL_VAULT_LIMITS = Object.freeze({ sessions: 10, bytes: SNAPSHOT_MAX_BYTES });
const VERSION = SNAPSHOT_VERSION;
const ID = /^[a-f0-9]{32}$/;
const HASH = /^[a-f0-9]{64}$/;

type Manifest = ReviewSnapshot & { id: string };
type Record_ = { id: string; manifest: Manifest; manifestSha256: string; blobs: Blob[] };
export type LocalReviewSummary = Pick<Manifest, "id" | "title" | "createdAt" | "bytes"> & { fileCount: number };
export type LocalReviewSave = ReviewSnapshotInput & { consent: true };
export type OpenedLocalReview = OpenedReviewSnapshot & { summary: LocalReviewSummary };
function localCrypto() {
  try {
    check(globalThis.indexedDB, "unavailable", "Secure browser storage is unavailable.");
    return snapshotCrypto();
  } catch { fail("unavailable", "Secure browser storage is unavailable."); }
}
function manifestOf(id: string, snapshot: ReviewSnapshot): Manifest {
  // Preserve v1 stored field order and digest compatibility.
  return {version:snapshot.version,id,title:snapshot.title,createdAt:snapshot.createdAt,
    files:snapshot.files,pairs:snapshot.pairs,bytes:snapshot.bytes};
}
async function manifestDigest(m: Manifest) {
  const h = await decisionDigest(new TextEncoder().encode(JSON.stringify(m)));
  check(h !== null, "unavailable", "Could not verify the saved comparison.");
  return h;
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
  const {id,...metadata}=raw.manifest;
  check(id===raw.id,"corrupt","Saved comparison metadata is damaged.");
  const snapshot=validateSnapshot(metadata);
  checkSnapshotBlobs(snapshot,raw.blobs);
  return {id:raw.id,manifest:manifestOf(raw.id,snapshot),manifestSha256:raw.manifestSha256,blobs:raw.blobs};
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
  const {snapshot,blobs}=await buildReviewSnapshot(input,signal);
  pending(signal);
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  const manifest = manifestOf(id,snapshot);
  const stored: Record_ = { id, manifest, manifestSha256: await manifestDigest(manifest),
    blobs };
  recordOf(stored);
  return transaction("readwrite", (store, done, abort) => {
    const request = store.getAll();
    request.onsuccess = () => {
      try {
        pending(signal);
        const records = request.result.map(recordOf);
        check(records.length < LOCAL_VAULT_LIMITS.sessions &&
          records.reduce((sum, r) => sum + r.manifest.bytes, snapshot.bytes) <= LOCAL_VAULT_LIMITS.bytes,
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
  return {summary:summary(manifest),...await openReviewSnapshot(manifest,blobs,signal)};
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
