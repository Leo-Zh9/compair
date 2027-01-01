import { extensions, kind, validate, type Settings } from "../formats/settings.ts";
import { PRIORITY, type Category, type Occurrence, type Report, type Scene } from "../types.ts";
import { type Decision, type Decisions } from "./review.ts";

type RequestedSettings = Settings & { precision: NonNullable<Settings["precision"]> };
type FilePin = { sha256: string; extension: string };
type GitPin = { commit: string; path: string };
export type DecisionSource =
  | { kind: "local"; base: FilePin; head: FilePin; settings: RequestedSettings }
  | { kind: "pr"; repo: string; pr: string; base: GitPin; head: GitPin; settings: RequestedSettings }
  | { kind: "sample"; repo: string; id: string; base: GitPin; head: GitPin }
  // The caller must hash the actual source artifacts, not labels like R1 or R2.
  | { kind: "derived"; id: string; version: number; sourceSha256: string };

type Hash = Pick<SubtleCrypto, "digest">;
type Store = Pick<Storage, "getItem" | "setItem">;
export type DecisionScope = Readonly<{ key: string; categories: readonly Category[] }>;
// Version 1 could contain decisions copied from an unrelated numbered row.
// Keep its contents untouched, including decisions that may have been valid.
const PRIOR_STORAGE_KEY = "compair:studio-decisions:v1";
const STORAGE_KEY = "compair:studio-decisions:v2";
const MAX_REPORT_CHARS = 2_000_000;
const MAX_ENTRIES = 32;
const MAX_DECISIONS = 1024;
const MAX_STORE_CHARS = 128_000;

const sha256 = /^[a-f0-9]{64}$/;
const gitSha = /^[a-f0-9]{40}$/;
const repoName = /^[a-z\d-]+\/[a-z\d_.-]+$/i;
const groupedRepo = /^[a-z\d-]+(\/[a-z\d_.-]+){1,4}$/i; // GitLab has groups inside groups
const shortId = /^[a-z\d][a-z\d_-]{0,127}$/;
const rowKey = /^(0|[1-9]\d*)$/;

export async function decisionDigest(bytes: Uint8Array<ArrayBuffer>, hash: Hash | null | undefined = globalThis.crypto?.subtle) {
  if (!hash) return null;
  try {
    const out = new Uint8Array(await hash.digest("SHA-256", bytes));
    if (out.length !== 32) return null;
    return Array.from(out, b => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

function object(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function canonical(value: unknown): string {
  const pieces: string[] = [];
  const active = new Set<object>();
  let size = 0;
  const add = (part: string) => {
    size += part.length;
    if (size > MAX_REPORT_CHARS) throw new Error("Review identity is too large.");
    pieces.push(part);
  };
  const walk = (v: unknown, depth: number) => {
    if (depth > 32) throw new Error("Review identity is too deep.");
    if (v === null || typeof v === "string" || typeof v === "boolean" ||
        (typeof v === "number" && Number.isFinite(v))) {
      add(JSON.stringify(v));
      return;
    }
    if ((!Array.isArray(v) && !object(v)) || active.has(v)) throw new Error("Invalid review identity.");
    active.add(v);
    if (Array.isArray(v)) {
      add("[");
      for (let i = 0; i < v.length; i++) {
        if (i) add(",");
        walk(v[i], depth + 1);
      }
      add("]");
    } else {
      add("{");
      let first = true;
      for (const key of Object.keys(v).sort()) {
        if (v[key] === undefined) continue;
        if (!first) add(",");
        first = false;
        add(JSON.stringify(key)); add(":"); walk(v[key], depth + 1);
      }
      add("}");
    }
    active.delete(v);
  };
  walk(value, 0);
  return pieces.join("");
}

function pinPath(path: string) {
  return typeof path === "string" && path.length <= 4096 &&
    !/[\x00-\x1f\x7f\\\uFFFD\p{Surrogate}]/u.test(path) &&
    path.split("/").every(part => part && part !== "." && part !== "..");
}

function settingsPin(settings: RequestedSettings) {
  validate(settings);
  if (!settings.precision) throw new Error("Requested precision must be explicit.");
  return { base: settings.base, head: settings.head, tolerance: settings.tolerance, precision: settings.precision };
}

function localPin(pin: FilePin) {
  if (typeof pin.sha256 !== "string" || !sha256.test(pin.sha256) || !extensions.includes(pin.extension)) throw new Error("Invalid file pin.");
  return { sha256: pin.sha256, extension: pin.extension };
}

function gitPin(pin: GitPin) {
  if (typeof pin.commit !== "string" || !gitSha.test(pin.commit) || !pinPath(pin.path)) throw new Error("Invalid Git revision.");
  return { commit: pin.commit, path: pin.path };
}

function sourcePin(source: DecisionSource) {
  switch (source.kind) {
    case "local": {
      const base = localPin(source.base), head = localPin(source.head);
      if (kind("file." + base.extension) !== kind("file." + head.extension)) throw new Error("Mismatched formats.");
      return { kind: source.kind, base, head, settings: settingsPin(source.settings) };
    }
    case "pr":
    case "sample": {
      if (!(source.kind === "pr" ? repoName : groupedRepo).test(source.repo) || !pinPath(source.repo)) throw new Error("Invalid repository.");
      const base = gitPin(source.base), head = gitPin(source.head), repo = source.repo.toLowerCase();
      if (kind(base.path) !== kind(head.path)) throw new Error("Mismatched formats.");
      if (source.kind === "pr") {
        if (!/^[1-9]\d{0,15}$/.test(source.pr)) throw new Error("Invalid pull request.");
        return { kind: source.kind, repo, pr: source.pr, base, head, settings: settingsPin(source.settings) };
      }
      if (!shortId.test(source.id)) throw new Error("Invalid sample.");
      return { kind: source.kind, repo, id: source.id, base, head };
    }
    case "derived":
      if (!shortId.test(source.id) || !Number.isSafeInteger(source.version) || source.version < 1 ||
          typeof source.sourceSha256 !== "string" || !sha256.test(source.sourceSha256)) throw new Error("Invalid derived source.");
      return { kind: source.kind, id: source.id, version: source.version, sourceSha256: source.sourceSha256 };
    default:
      throw new Error("Unknown review source.");
  }
}

// Mesh readers encode an object counter from a process-local WeakMap in
// instanceId (formats/shapes.ts). Its numeric value has no semantic meaning;
// equality, order, handedness and all six scale terms do. Normalize just that
// recognized representation, leaving actual source/CAD definition IDs intact.
function occurrenceSemantics(scene: Scene, live: boolean) {
  const aliases = new Map<string, number>();
  const normalize = (occurrences: Occurrence[]) => occurrences.map(occ => {
    if (!live || typeof occ.def !== "string") return occ;
    const parts = occ.def.split(";").map(part => /^(0|[1-9]\d*),(true|false),(-?\d+(?:,-?\d+){5})$/.exec(part));
    if (parts.some(part => !part)) return occ;
    return { ...occ, def: { meshInstance: parts.map(part => {
      const [, counter, hand, scales] = part!;
      if (!aliases.has(counter)) aliases.set(counter, aliases.size);
      return [aliases.get(counter), hand, scales];
    }) } };
  });
  return { base: normalize(scene.base), head: normalize(scene.head) };
}

// Ordered input pins + all report semantics + the occurrence metadata that
// row indices refer to. No mesh buffers or source names are written to storage.
export async function decisionScope(source: DecisionSource, report: Report, scene: Scene, hash: Hash | null | undefined = globalThis.crypto?.subtle): Promise<DecisionScope | null> {
  if (!hash) return null;
  try {
    if (!Array.isArray(report.changes) || !Array.isArray(scene.base) || !Array.isArray(scene.head) ||
        (report.mode !== "exact" && report.mode !== "approximate")) return null;
    const input = sourcePin(source);
    const categories = report.changes.map(change => {
      if (!PRIORITY.includes(change.category)) throw new Error("Unknown change type.");
      for (const side of ["base", "head"] as const) {
        if (!Array.isArray(change.occ[side]) || change.occ[side].some(i => !Number.isSafeInteger(i) || i < 0 ||
          i >= scene[side].length || !object(scene[side][i]))) throw new Error("Invalid change occurrence.");
      }
      return change.category;
    });
    const semantics = { report, flat: !!scene.flat, registration: scene.registration,
      pairs: scene.pairs, ...occurrenceSemantics(scene, source.kind === "local" || source.kind === "pr") };
    const fingerprint = await decisionDigest(new TextEncoder().encode(canonical(semantics)), hash);
    if (!fingerprint) return null;
    const key = await decisionDigest(new TextEncoder().encode(canonical({
      schema: 1, source: input, report: fingerprint,
    })), hash);
    return key ? Object.freeze({ key, categories: Object.freeze(categories) }) : null;
  } catch {
    return null;
  }
}

type Entry = { key: string; decisions: Decisions };

function exactKeys(value: Record<string, unknown>, ...keys: string[]) {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validatedDecisions(value: unknown, scope?: DecisionScope): Decisions | null {
  if (!object(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_DECISIONS) return null;
  const valid: Decisions = {};
  for (const [key, decision] of entries) {
    const row = Number(key);
    if (!rowKey.test(key) || !Number.isSafeInteger(row) ||
        (decision !== "accepted" && decision !== "investigate")) return null;
    if (scope) {
      const category = scope.categories[row];
      if (!category || (decision === "accepted" && (category === "geometry_inconclusive" ||
          category === "unresolved_identity"))) return null;
    }
    valid[row] = decision as Decision;
  }
  return valid;
}

function readStore(storage: Pick<Store, "getItem">, key = STORAGE_KEY, version = 2): Entry[] {
  const raw = storage.getItem(key);
  if (!raw || raw.length > MAX_STORE_CHARS) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!object(data) || !exactKeys(data, "version", "entries") || data.version !== version ||
      !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES) return [];
  const seen = new Set<string>();
  const result: Entry[] = [];
  for (const entry of data.entries) {
    if (!object(entry) || !exactKeys(entry, "key", "decisions") || typeof entry.key !== "string" ||
        !sha256.test(entry.key) || seen.has(entry.key)) return [];
    const decisions = validatedDecisions(entry.decisions);
    if (!decisions) return [];
    seen.add(entry.key);
    result.push({ key: entry.key, decisions });
  }
  return result;
}

export function readReviewDecisions(scope: DecisionScope | null, storage?: Store | null): Decisions {
  if (!scope || !storage || !sha256.test(scope.key)) return {};
  try {
    const entry = readStore(storage).find(e => e.key === scope.key);
    return validatedDecisions(entry?.decisions, scope) ?? {};
  } catch {
    return {};
  }
}

// A matching v1 scope is evidence only that decisions were saved, not that
// the reviewer actually chose them. Never restore or rewrite those entries.
export function hasQuarantinedDecisions(scope: DecisionScope | null, storage?: Pick<Store, "getItem"> | null): boolean {
  if (!scope || !storage || !sha256.test(scope.key)) return false;
  try {
    return readStore(storage, PRIOR_STORAGE_KEY, 1).some(entry => entry.key === scope.key && Object.keys(entry.decisions).length > 0);
  } catch {
    return false;
  }
}

/** The earlier viewer saved bare row numbers, not report identity. Never transfer them. */
export function hasEarlierDecisions(key: string, storage?: Pick<Store, "getItem"> | null): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_STORE_CHARS) return false;
    const found: unknown = JSON.parse(raw);
    return object(found) && Object.entries(found).some(([row, decision]) =>
      rowKey.test(row) && (decision === "accepted" || decision === "investigate"));
  } catch {
    return false; // unreadable storage stays untouched
  }
}

// What was flagged in a file, for a review that has this file as its base. Approvals are never handed on.
const priorFlagKey = (sha: string) => "compair:check:" + sha;
const flagKey = (sha: string) => "compair:check:v2:" + sha;

// Old summaries may also contain flags copied from unrelated rows.
export function hasEarlierFlags(sha: string, storage?: Pick<Store, "getItem"> | null): boolean {
  if (!storage) return false;
  try {
    const old: unknown = JSON.parse(storage.getItem(priorFlagKey(sha)) ?? "[]");
    return Array.isArray(old) && old.some(name => typeof name === "string");
  } catch {
    return false;
  }
}

export function writeFlags(sha: string, names: string[], storage?: Store | null) {
  try {
    storage?.setItem(flagKey(sha), JSON.stringify(names));
  } catch {
    return; // no room, so the next review has no reminder
  }
}

export function readFlags(sha: string, storage?: Store | null): string[] {
  try {
    const found: unknown = JSON.parse(storage?.getItem(flagKey(sha)) ?? "[]");
    return Array.isArray(found) ? found.filter(name => typeof name === "string") : [];
  } catch {
    return [];
  }
}

// One bounded, namespaced store; every write promotes that report to the front.
// Failed storage or validation leaves decisions session-only, not guessed from
// timestamps, names, or per-report keys. The caller retains its in-memory map.
export function writeReviewDecisions(scope: DecisionScope | null, decisions: Decisions, storage?: Store | null): boolean {
  if (!scope || !storage || !sha256.test(scope.key)) return false;
  try {
    const valid = validatedDecisions(decisions, scope);
    if (!valid) return false;
    const entries = readStore(storage).filter(e => e.key !== scope.key);
    if (Object.keys(valid).length) entries.unshift({ key: scope.key, decisions: valid });
    entries.splice(MAX_ENTRIES);
    let raw = JSON.stringify({ version: 2, entries });
    while (raw.length > MAX_STORE_CHARS && entries.length > 1) {
      entries.pop();
      raw = JSON.stringify({ version: 2, entries });
    }
    if (raw.length > MAX_STORE_CHARS) return false;
    storage.setItem(STORAGE_KEY, raw);
    return true;
  } catch {
    return false;
  }
}
