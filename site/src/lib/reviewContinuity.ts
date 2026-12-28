// A receipt identifies evidence, never approval. The caller must obtain Git
// ancestry independently and construct pins from the bytes actually read.
import { kind, validate, type Settings } from "../formats/settings.ts";
import { decisionDigest } from "./reviewDecisionStore.ts";

type Hash = Pick<SubtleCrypto, "digest">;
type SettingsPin = Settings & { precision: NonNullable<Settings["precision"]> };
type Resource = { path: string; sha256: string; bytes: number };
type Closure = { primary: Resource; dependencies: Resource[]; dependencyClosure: "verified" };
type Pair = { base: Closure; head: Closure; coverage: "complete" | "partial" | "inconclusive";
  mode: "exact" | "approximate"; evidenceSha256: string };
export type ReviewReceipt = {
  schema: 1; source: "reviewer-selected" | "ci"; role: "overall";
  repo: string; pr: string; baseCommit: string; headCommit: string;
  engineSha256: string; settings: SettingsPin; scopeSha256: string; overallEvidenceSha256: string;
  coverage: "complete" | "partial" | "inconclusive"; pairs: Pair[];
};
export type ReviewSelection = { headCommit: string; overallEvidenceSha256: string };
export type Ancestry = { repo: string; previous: string; current: string;
  status: "ancestor" | "not-ancestor" | "unknown" };

const SHA = /^[a-f0-9]{64}$/;
const GIT = /^[a-f0-9]{40}$/;
const MAX_RESOURCES = 512;
const MAX_PAIRS = 512;
const MAX_EVIDENCE = 2_000_000;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value));
}
function keys(value: unknown, ...allowed: string[]): value is Record<string, unknown> {
  return record(value) && Reflect.ownKeys(value).length === allowed.length &&
    allowed.every(k => {
      const descriptor = Object.getOwnPropertyDescriptor(value, k);
      return !!descriptor && descriptor.enumerable && Object.hasOwn(descriptor, "value");
    });
}
function dense(value: unknown, max: number): value is unknown[] {
  if (!Array.isArray(value) || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) {
    const item = Object.getOwnPropertyDescriptor(value, String(i));
    if (!item || !item.enumerable || !Object.hasOwn(item, "value")) return false;
  }
  return true;
}
function pathOK(path: unknown): path is string {
  return typeof path === "string" && path.length <= 4096 &&
    !/[\x00-\x1f\x7f\\\uFFFD\p{Surrogate}]/u.test(path) &&
    path.split("/").every(p => p && p !== "." && p !== "..");
}
function digestOK(value: unknown): value is string {
  return typeof value === "string" && SHA.test(value);
}
function gitOK(value: unknown): value is string {
  return typeof value === "string" && GIT.test(value) && !/^0+$/.test(value);
}
function coverageOK(value: unknown) {
  return value === "complete" || value === "partial" || value === "inconclusive";
}
function resourceOK(value: unknown): value is Resource {
  return keys(value, "path", "sha256", "bytes") && pathOK(value.path) &&
    digestOK(value.sha256) && typeof value.bytes === "number" &&
    Number.isSafeInteger(value.bytes) && value.bytes > 0;
}
function closureOK(value: unknown): value is Closure {
  return keys(value, "primary", "dependencies", "dependencyClosure") && value.dependencyClosure === "verified" &&
    resourceOK(value.primary) &&
    dense(value.dependencies, MAX_RESOURCES) &&
    value.dependencies.every(resourceOK) &&
    value.dependencies.every((r, i, all) => r.path !== (value.primary as Resource).path &&
      (!i || all[i - 1].path < r.path));
}
function pairOK(value: unknown): value is Pair {
  if (!keys(value, "base", "head", "mode", "coverage", "evidenceSha256") ||
      !closureOK(value.base) || !closureOK(value.head) || !coverageOK(value.coverage) ||
      !digestOK(value.evidenceSha256) || (value.mode !== "exact" && value.mode !== "approximate")) return false;
  try {
    const family = kind(value.base.primary.path);
    return family === kind(value.head.primary.path);
  } catch { return false; }
}
function settingsOK(value: unknown): value is SettingsPin {
  if (!keys(value, "base", "head", "tolerance", "precision") || typeof value.base !== "string" ||
      typeof value.head !== "string" || typeof value.precision !== "string" ||
      typeof value.tolerance !== "number") return false;
  try { validate(value as SettingsPin); return true; } catch { return false; }
}
function pairKey(pair: Pair) {
  return JSON.stringify([pair.base.primary.path, pair.head.primary.path]);
}

// A canonical receipt must contain only the fixed fields and unique ordered
// paths. Callers should validate parsed JSON before using any field or storing.
export function validReviewReceipt(value: unknown): value is ReviewReceipt {
  try {
    if (!keys(value, "schema", "source", "role", "repo", "pr", "baseCommit", "headCommit",
        "engineSha256", "settings", "scopeSha256", "overallEvidenceSha256", "coverage", "pairs") ||
        value.schema !== 1 || value.role !== "overall" ||
        (value.source !== "reviewer-selected" && value.source !== "ci") ||
        typeof value.repo !== "string" || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(value.repo) ||
        !pathOK(value.repo) || typeof value.pr !== "string" || !/^[1-9][0-9]{0,15}$/.test(value.pr) ||
        !gitOK(value.baseCommit) || !gitOK(value.headCommit) ||
        !digestOK(value.engineSha256) || !digestOK(value.scopeSha256) || !digestOK(value.overallEvidenceSha256) ||
        !settingsOK(value.settings) || !coverageOK(value.coverage) ||
        !dense(value.pairs, MAX_PAIRS) ||
        !value.pairs.every(pairOK)) return false;
    const pairs = value.pairs;
    return new Set(pairs.map(p => p.base.primary.path)).size === pairs.length &&
      new Set(pairs.map(p => p.head.primary.path)).size === pairs.length &&
      pairs.every((pair, i) => !i || pairKey(pairs[i - 1]) < pairKey(pair)) &&
      (value.coverage !== "complete" || pairs.every(pair => pair.coverage === "complete"));
  } catch { return false; }
}

// Reject unresolved Git LFS pointer files. For LFS, the caller must provide
// the expected SHA-256 and size from the Git pointer, alongside resolved bytes.
export async function pinResolvedResource(path: string, bytes: Uint8Array<ArrayBuffer>,
    lfs: { sha256: string; bytes: number } | null,
    hash: Hash | null | undefined = globalThis.crypto?.subtle): Promise<Resource | null> {
  if (!pathOK(path) || !(bytes instanceof Uint8Array) || !bytes.length || !hash) return null;
  // Recognize a pointer-like first line even when malformed by added
  // whitespace or a missing version number; ordinary embedded text is fine.
  const white = (n: number) => n === 32 || (n >= 9 && n <= 13);
  let start = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  while (start < bytes.length && white(bytes[start])) start++;
  const decode = (from: number, to: number) => new TextDecoder().decode(bytes.subarray(from, to));
  if (decode(start, start + 7) === "version" && white(bytes[start + 7])) {
    start += 7;
    while (start < bytes.length && white(bytes[start])) start++;
    const marker = "https://git-lfs.github.com/spec/v";
    if (decode(start, start + marker.length) === marker) return null;
  }
  const prefix = decode(0, 256).trimStart();
  if (/^version\s+https:\/\/git-lfs\.github\.com\/spec\/v/.test(prefix)) return null;
  const sha256 = await decisionDigest(bytes, hash);
  if (!sha256 || (lfs !== null && (!keys(lfs, "sha256", "bytes") ||
      lfs.sha256 !== sha256 || lfs.bytes !== bytes.length))) return null;
  return { path, sha256, bytes: bytes.length };
}

// Canonicalize only trusted normalized evidence emitted by the reader. Array
// order and all values remain significant; no heuristic renumbering, sorting
// findings, or occurrence matching. A changed fingerprint forces re-review.
export async function evidenceFingerprint(value: unknown,
    hash: Hash | null | undefined = globalThis.crypto?.subtle): Promise<string | null> {
  try {
    const active = new Set<object>(), parts: string[] = [];
    let length = 0;
    function token(s: string) { length += s.length; if (length > MAX_EVIDENCE) throw Error(); parts.push(s); }
    function walk(v: unknown, depth: number): void {
      if (depth > 32) throw Error();
      if (v === null || typeof v === "string" || typeof v === "boolean" ||
          (typeof v === "number" && Number.isFinite(v) && !Object.is(v, -0))) return token(JSON.stringify(v));
      if ((!Array.isArray(v) && !record(v)) || active.has(v)) throw Error();
      active.add(v);
      if (Object.getOwnPropertySymbols(v).length) throw Error();
      if (Array.isArray(v)) {
        if (!dense(v, MAX_EVIDENCE)) throw Error();
        token("[");
        for (let i = 0; i < v.length; i++) {
          if (i) token(",");
          const item = Object.getOwnPropertyDescriptor(v, String(i));
          if (!item || !Object.hasOwn(item, "value")) throw Error();
          walk(item.value, depth + 1);
        }
        token("]");
      } else {
        token("{");
        const names = Object.keys(v).sort();
        if (Reflect.ownKeys(v).length !== names.length) throw Error();
        for (let i = 0; i < names.length; i++) {
          if (i) token(",");
          const item = Object.getOwnPropertyDescriptor(v, names[i]);
          if (!item || !Object.hasOwn(item, "value")) throw Error();
          token(JSON.stringify(names[i])); token(":"); walk(item.value, depth + 1);
        }
        token("}");
      }
      active.delete(v);
    }
    walk(value, 0);
    return await decisionDigest(new TextEncoder().encode(parts.join("")), hash);
  } catch { return null; }
}

type Continuity = { status: "unverified" } | { status: "verified-lineage";
  unchangedEvidence: string[]; reviewAgain: string[]; absentPrevious: string[] };

// This is evidence continuity only, never a statement that geometry is
// unchanged or approved. Only exact unchanged file pairs can be carried;
// removed or modified pairs require human review. Caller must independently
// establish the entire dependency closure and input-scope fingerprint.
export function compareReviewReceipts(previous: unknown, current: unknown, ancestry: Ancestry,
    selection: ReviewSelection): Continuity {
  const invalid = { status: "unverified" } as const;
  if (!validReviewReceipt(previous) || !validReviewReceipt(current) ||
      previous.source !== "reviewer-selected" || !keys(selection, "headCommit", "overallEvidenceSha256") ||
      selection.headCommit !== previous.headCommit || selection.overallEvidenceSha256 !== previous.overallEvidenceSha256 ||
      previous.repo !== current.repo ||
      previous.pr !== current.pr || previous.baseCommit !== current.baseCommit ||
      previous.headCommit === current.headCommit || previous.engineSha256 !== current.engineSha256 ||
      previous.scopeSha256 !== current.scopeSha256 || previous.coverage !== "complete" ||
      current.coverage !== "complete" || !keys(ancestry, "repo", "previous", "current", "status") ||
      ancestry.repo !== current.repo || ancestry.previous !== previous.headCommit ||
      ancestry.current !== current.headCommit || ancestry.status !== "ancestor" ||
      (["base", "head", "tolerance", "precision"] as const).some(k => previous.settings[k] !== current.settings[k])) return invalid;
  const before = new Map(previous.pairs.map(pair => [pairKey(pair), pair]));
  const sameClosure = (a: Closure, b: Closure) => {
    const left = [a.primary, ...a.dependencies], right = [b.primary, ...b.dependencies];
    return left.length === right.length && left.every((r, i) => r.path === right[i].path &&
      r.sha256 === right[i].sha256 && r.bytes === right[i].bytes);
  };
  const unchangedEvidence: string[] = [], reviewAgain: string[] = [];
  for (const pair of current.pairs) {
    const key = pairKey(pair), old = before.get(key);
    before.delete(key);
    const same = old && old.mode === "exact" && pair.mode === "exact" &&
      old.coverage === "complete" && pair.coverage === "complete" &&
      sameClosure(old.base, pair.base) && sameClosure(old.head, pair.head) &&
      old.evidenceSha256 === pair.evidenceSha256;
    (same ? unchangedEvidence : reviewAgain).push(key);
  }
  return { status: "verified-lineage", unchangedEvidence, reviewAgain,
    absentPrevious: [...before.keys()] };
}
