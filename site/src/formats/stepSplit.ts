import { unbroken, type OcctNode } from "../approx/flatten.ts";
import { compact } from "../approx/precision.ts";
import type { CadMesh } from "./shells.ts";
import { partsElsewhere } from "./stepShapes.ts";
import { decoded, textOf } from "./stepText.ts";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface SplitOccurrence {
  id: string;
  defId: string;
  name: string;
  path: string[];
  /**
   * 16-element column-major 4x4 affine transform mapping the definition's
   * local millimeter frame into the assembly world millimeter frame
   * (same memory layout as Three.js Matrix4.elements / WebGL).
   */
  matrix: Float64Array;
  mirrored: boolean;
  unitScaleToMm: number;
}

export interface SplitDefinition {
  defId: string;
  name: string;
  entityIds: number[];
  faceCount: number;
  byteSize: number;
  stepBytes: Uint8Array;
  unitScaleToMm: number;
}

export type SplitPlan =
  | {
      splittable: true;
      header: string;
      definitions: SplitDefinition[];
      occurrences: SplitOccurrence[];
      totalFaces: number;
      fileBytes: number;
      uniqueDefs: number;
      dedupRatio: number;
      maxDefShare: number;
      lptOrder: string[];
    }
  | {
      splittable: false;
      reason: string;
    };

export interface WorkerPlan {
  workers: number;
  mode: "unsplit" | "split";
  reason: string;
  estimatedWorkerMemMb: number;
}

export interface DefMesh {
  name: string;
  positions: Float64Array | Float32Array;
  normals?: Float32Array | Float64Array;
  index: Uint32Array;
  color?: number[];
  brep_faces?: Array<{ first: number; last: number; color?: number[] | null }>;
  partOf?: number;
}

export interface DefMeshResult {
  defId: string;
  meshes: DefMesh[];
}

export interface WorkerPlanOptions {
  cores?: number;
  warm?: boolean;
  maxWorkers?: number;
  memoryBudgetMb?: number;
}

export type StitchedMesh = CadMesh & {
  attributes: {
    position: { array: number[] };
    normal?: { array: number[] };
  };
};

// ---------------------------------------------------------------------------
// Benchmark-grounded crossover constants
// Measured on Apple M1 8-core, Node v24.24.0, occt-import-js@0.0.23
// (baseline WASM heap ~28.6 MiB/worker, incremental RSS ~30 MiB/worker).
// ---------------------------------------------------------------------------

const MIN_UNIQUE_DEFS = 10;
const MIN_FILE_BYTES = 100 * 1024;
const MIN_TOTAL_FACES = 130;
const MAX_DEF_SHARE = 0.70;
const MID_UNIQUE_DEFS = 20;
const HIGH_UNIQUE_DEFS = 150;
const BASE_WORKER_MEM_MB = 29;
const EXTRA_WORKER_MEM_MB = 30;
const MAX_DAG_DEPTH = 100;

// ---------------------------------------------------------------------------
// 4x4 column-major affine matrix helpers (Float64 precision)
// ---------------------------------------------------------------------------

function mat4Identity(): Float64Array {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function mat4Mul(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

export function mat4Det3(m: Float64Array): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5])
  );
}

function mat3InverseTranspose(m: Float64Array): Float64Array | null {
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  // Cofactor / det already equals A^{-T}, and its sign matches outward normals
  // after flipping triangle winding when det < 0.
  return new Float64Array([
    c00 * inv, c01 * inv, c02 * inv,
    c10 * inv, c11 * inv, c12 * inv,
    c20 * inv, c21 * inv, c22 * inv,
  ]);
}

function mat4InverseAffine(m: Float64Array): Float64Array | null {
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const tx = m[12], ty = m[13], tz = m[14];
  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const c10 = -(a01 * a22 - a02 * a21);
  const c11 = a00 * a22 - a02 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c20 = a01 * a12 - a02 * a11;
  const c21 = -(a00 * a12 - a02 * a10);
  const c22 = a00 * a11 - a01 * a10;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  const r00 = c00 * inv, r01 = c10 * inv, r02 = c20 * inv;
  const r10 = c01 * inv, r11 = c11 * inv, r12 = c21 * inv;
  const r20 = c02 * inv, r21 = c12 * inv, r22 = c22 * inv;
  const out = new Float64Array(16);
  out[0] = r00; out[4] = r01; out[8] = r02;
  out[1] = r10; out[5] = r11; out[9] = r12;
  out[2] = r20; out[6] = r21; out[10] = r22;
  out[12] = -(r00 * tx + r01 * ty + r02 * tz);
  out[13] = -(r10 * tx + r11 * ty + r12 * tz);
  out[14] = -(r20 * tx + r21 * ty + r22 * tz);
  out[15] = 1;
  return out;
}

export function transformPositions(
  positions: Float64Array | Float32Array,
  matrix: Float64Array,
): Float64Array {
  const out = new Float64Array(positions.length);
  const m0 = matrix[0], m1 = matrix[1], m2 = matrix[2];
  const m4 = matrix[4], m5 = matrix[5], m6 = matrix[6];
  const m8 = matrix[8], m9 = matrix[9], m10 = matrix[10];
  const m12 = matrix[12], m13 = matrix[13], m14 = matrix[14];
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    out[i] = m0 * x + m4 * y + m8 * z + m12;
    out[i + 1] = m1 * x + m5 * y + m9 * z + m13;
    out[i + 2] = m2 * x + m6 * y + m10 * z + m14;
  }
  return out;
}

type Vec3 = [number, number, number];

function vecDot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecCross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vecNorm(a: Vec3): Vec3 | null {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (!Number.isFinite(len) || len < 1e-12) return null;
  return [a[0] / len, a[1] / len, a[2] / len];
}

function vecSubScaled(a: Vec3, b: Vec3, s: number): Vec3 {
  return [a[0] - b[0] * s, a[1] - b[1] * s, a[2] - b[2] * s];
}

// ---------------------------------------------------------------------------
// Part-21 entity scanner & argument parser
// ---------------------------------------------------------------------------

interface ComplexPart {
  type: string;
  argsText: string;
}

interface StepEntity {
  id: number;
  type: string;
  isComplex: boolean;
  complexParts?: ComplexPart[];
  argsText: string;
  raw: string;
  start: number;
  end: number;
  refs: number[];
}

type StepArg =
  | { kind: "str"; value: string }
  | { kind: "ref"; id: number }
  | { kind: "num"; value: number }
  | { kind: "enum"; value: string }
  | { kind: "list"; items: StepArg[] }
  | { kind: "typed"; type: string; items: StepArg[] }
  | { kind: "empty"; token: string };

const EXTERNAL_REF_TYPES = new Set([
  "DOCUMENT_FILE",
  "EXTERNAL_SOURCE",
  "EXTERNALLY_DEFINED_ITEM",
  "EXTERNAL_IDENTIFICATION_ASSIGNMENT",
]);

const GEOMETRY_REP_TYPES = new Set([
  "ADVANCED_BREP_SHAPE_REPRESENTATION",
  "FACETED_BREP_SHAPE_REPRESENTATION",
  "MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
]);

const UNSUPPORTED_REP_TYPES = new Set([
  "GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION",
  "EDGE_BASED_WIREFRAME_SHAPE_REPRESENTATION",
  "SHELL_BASED_WIREFRAME_SHAPE_REPRESENTATION",
  "CONSTRUCTIVE_GEOMETRY_REPRESENTATION",
  "TESSELLATED_SHAPE_REPRESENTATION",
  "SHAPE_REPRESENTATION_WITH_PARAMETERS",
  "NON_MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
]);

const UNSUPPORTED_ITEM_TYPES = new Set([
  "GEOMETRIC_CURVE_SET",
  "GEOMETRIC_SET",
  "WIREFRAME_MODEL",
  "EDGE_BASED_WIREFRAME_MODEL",
  "SHELL_BASED_WIREFRAME_MODEL",
]);

const SOLID_ITEM_TYPES = new Set([
  "MANIFOLD_SOLID_BREP",
  "BREP_WITH_VOIDS",
  "FACETED_BREP",
  "SHELL_BASED_SURFACE_MODEL",
]);

const SI_PREFIX_SCALE: Record<string, number> = {
  EXA: 1e18,
  PETA: 1e15,
  TERA: 1e12,
  GIGA: 1e9,
  MEGA: 1e6,
  KILO: 1e3,
  HECTO: 1e2,
  DECA: 1e1,
  DECI: 1e-1,
  CENTI: 1e-2,
  MILLI: 1e-3,
  MICRO: 1e-6,
  NANO: 1e-9,
  PICO: 1e-12,
  FEMTO: 1e-15,
  ATTO: 1e-18,
};

function skipWsAndComments(text: string, i: number): number {
  const n = text.length;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch <= 32) {
      i++;
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 2;
      continue;
    }
    break;
  }
  return i;
}

/**
 * Strip single-quoted strings and block comments while preserving layout,
 * returning entity reference numbers found outside strings/comments.
 */
function extractRefs(text: string): number[] {
  const refs: number[] = [];
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 39) {
      // Single-quoted string with '' escape
      i++;
      while (i < n) {
        if (text.charCodeAt(i) === 39) {
          if (text.charCodeAt(i + 1) === 39) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === 35) {
      let j = i + 1;
      let id = 0;
      while (j < n) {
        const d = text.charCodeAt(j);
        if (d < 48 || d > 57) break;
        id = id * 10 + (d - 48);
        j++;
      }
      if (j > i + 1) {
        refs.push(id);
        i = j - 1;
      }
    }
  }
  return refs;
}

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  const n = text.length;
  for (let i = openIdx; i < n; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 39) {
      i++;
      while (i < n) {
        if (text.charCodeAt(i) === 39) {
          if (text.charCodeAt(i + 1) === 39) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    if (ch === 40) depth++;
    else if (ch === 41) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseComplexParts(inner: string): ComplexPart[] | null {
  const parts: ComplexPart[] = [];
  let i = 0;
  const n = inner.length;
  while (i < n) {
    i = skipWsAndComments(inner, i);
    if (i < 0) return null;
    if (i >= n) break;
    const start = i;
    while (i < n && /[A-Za-z0-9_]/.test(inner[i])) i++;
    const type = inner.slice(start, i).toUpperCase();
    if (!type) return null;
    i = skipWsAndComments(inner, i);
    if (i < 0 || inner[i] !== "(") return null;
    const close = findMatchingParen(inner, i);
    if (close === -1) return null;
    parts.push({ type, argsText: inner.slice(i + 1, close) });
    i = close + 1;
  }
  return parts.length ? parts : null;
}

function parseArgs(argsText: string): StepArg[] | null {
  const args: StepArg[] = [];
  let i = 0;
  const n = argsText.length;
  while (i < n) {
    i = skipWsAndComments(argsText, i);
    if (i < 0) return null;
    if (i >= n) break;
    const ch = argsText[i];
    if (ch === "'") {
      const start = i + 1;
      i++;
      let closed = false;
      while (i < n) {
        if (argsText[i] === "'") {
          if (argsText[i + 1] === "'") {
            i += 2;
            continue;
          }
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return null;
      args.push({ kind: "str", value: decoded(argsText.slice(start, i)) });
      i++;
    } else if (ch === "#") {
      let j = i + 1;
      let id = 0;
      while (j < n) {
        const d = argsText.charCodeAt(j);
        if (d < 48 || d > 57) break;
        id = id * 10 + (d - 48);
        j++;
      }
      if (j === i + 1) return null;
      args.push({ kind: "ref", id });
      i = j;
    } else if (ch === "(") {
      const close = findMatchingParen(argsText, i);
      if (close === -1) return null;
      const items = parseArgs(argsText.slice(i + 1, close));
      if (!items) return null;
      args.push({ kind: "list", items });
      i = close + 1;
    } else if (ch === ".") {
      const end = argsText.indexOf(".", i + 1);
      if (end === -1) return null;
      args.push({ kind: "enum", value: argsText.slice(i + 1, end).toUpperCase() });
      i = end + 1;
    } else if (ch === "$" || ch === "*") {
      args.push({ kind: "empty", token: ch });
      i++;
    } else if (/[-+\d]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[0-9.eE+-]/.test(argsText[i])) i++;
      const value = Number(argsText.slice(start, i));
      if (!Number.isFinite(value)) return null;
      args.push({ kind: "num", value });
    } else if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_]/.test(argsText[i])) i++;
      const type = argsText.slice(start, i).toUpperCase();
      const next = skipWsAndComments(argsText, i);
      if (next >= 0 && argsText[next] === "(") {
        const close = findMatchingParen(argsText, next);
        if (close === -1) return null;
        const items = parseArgs(argsText.slice(next + 1, close));
        if (!items) return null;
        args.push({ kind: "typed", type, items });
        i = close + 1;
      } else {
        args.push({ kind: "empty", token: type });
      }
    } else {
      return null;
    }
    i = skipWsAndComments(argsText, i);
    if (i < 0) return null;
    if (i < n) {
      if (argsText[i] !== ",") return null;
      i++;
    }
  }
  return args;
}

interface ParsedStepFile {
  header: string;
  entities: Map<number, StepEntity>;
  maxId: number;
  styledByTarget: Map<number, number[]>;
  hasMdGpr: boolean;
}

function scanPart21(bytes: Uint8Array): ParsedStepFile | { error: string } {
  if (bytes.includes(0)) {
    return { error: "STEP file contains null bytes and cannot be safely split." };
  }
  const text = textOf(bytes);
  const startMatch = /^\uFEFF?\s*ISO-10303-21\s*;/i.exec(text);
  if (!startMatch) {
    return { error: "Missing or invalid ISO-10303-21; file header." };
  }

  // Locate sections outside strings and comments.
  let pos = startMatch[0].length;
  const headerStartMatch = /^\s*HEADER\s*;/i.exec(text.slice(pos));
  if (!headerStartMatch) {
    return { error: "Missing HEADER; section in STEP file." };
  }
  const headerBodyStart = pos + headerStartMatch[0].length;
  const headerEnd = findSectionEnd(text, headerBodyStart);
  if (!headerEnd) {
    return { error: "Truncated or malformed HEADER; section (missing ENDSEC;)." };
  }
  const header = text.slice(headerBodyStart, headerEnd.keywordStart).trim();

  pos = headerEnd.afterSemicolon;
  const dataStartMatch = /^\s*DATA(?:\s*\([^)]*\))?\s*;/i.exec(text.slice(pos));
  if (!dataStartMatch) {
    return { error: "Missing DATA; section in STEP file." };
  }
  pos += dataStartMatch[0].length;

  const entities = new Map<number, StepEntity>();
  const styledByTarget = new Map<number, number[]>();
  let maxId = 0;
  let hasMdGpr = false;
  let foundDataEnd = false;
  const n = text.length;

  while (pos < n) {
    pos = skipWsAndComments(text, pos);
    if (pos < 0) {
      return { error: "Unclosed block comment in DATA; section." };
    }
    if (pos >= n) break;

    if (text[pos] === "#") {
      const entityStart = pos;
      let j = pos + 1;
      let id = 0;
      while (j < n) {
        const d = text.charCodeAt(j);
        if (d < 48 || d > 57) break;
        id = id * 10 + (d - 48);
        j++;
      }
      if (j === pos + 1) {
        return { error: `Invalid entity id at offset ${entityStart}.` };
      }
      pos = skipWsAndComments(text, j);
      if (pos < 0 || text[pos] !== "=") {
        return { error: `Expected '=' after entity #${id}.` };
      }
      pos = skipWsAndComments(text, pos + 1);
      if (pos < 0 || pos >= n) {
        return { error: `Truncated entity #${id}.` };
      }

      let type = "";
      let isComplex = false;
      let complexParts: ComplexPart[] | undefined;
      let argsText = "";

      if (text[pos] === "(") {
        isComplex = true;
        const close = findMatchingParen(text, pos);
        if (close === -1) {
          return { error: `Unclosed complex entity #${id}.` };
        }
        const inner = text.slice(pos + 1, close);
        complexParts = parseComplexParts(inner) ?? undefined;
        if (!complexParts) {
          return { error: `Could not parse complex entity #${id}.` };
        }
        type = "(COMPLEX)";
        argsText = inner;
        pos = skipWsAndComments(text, close + 1);
      } else {
        const tStart = pos;
        while (pos < n && /[A-Za-z0-9_]/.test(text[pos])) pos++;
        type = text.slice(tStart, pos).toUpperCase();
        if (!type) {
          return { error: `Missing entity type for #${id}.` };
        }
        pos = skipWsAndComments(text, pos);
        if (pos < 0 || text[pos] !== "(") {
          return { error: `Expected '(' for entity #${id} (${type}).` };
        }
        const close = findMatchingParen(text, pos);
        if (close === -1) {
          return { error: `Unclosed entity #${id} (${type}).` };
        }
        argsText = text.slice(pos + 1, close);
        pos = skipWsAndComments(text, close + 1);
      }

      if (pos < 0 || text[pos] !== ";") {
        return { error: `Missing ';' terminating entity #${id}.` };
      }
      const entityEnd = pos + 1;
      const raw = text.slice(entityStart, entityEnd);
      const refs = extractRefs(argsText);
      const entity: StepEntity = { id, type, isComplex, complexParts, argsText, raw, start: entityStart, end: entityEnd, refs };
      entities.set(id, entity);
      if (id > maxId) maxId = id;

      if (type === "STYLED_ITEM" || type === "OVER_RIDING_STYLED_ITEM") {
        const args = parseArgs(argsText);
        const item = args?.[2];
        if (item?.kind === "ref") {
          const list = styledByTarget.get(item.id);
          if (list) list.push(id);
          else styledByTarget.set(item.id, [id]);
        }
      } else if (type === "MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION") {
        hasMdGpr = true;
      }

      pos = entityEnd;
    } else if (/^ENDSEC\s*;/i.test(text.slice(pos))) {
      const m = /^ENDSEC\s*;/i.exec(text.slice(pos))!;
      pos += m[0].length;
      foundDataEnd = true;
      break;
    } else {
      return { error: `Unexpected token in DATA; section near offset ${pos}.` };
    }
  }

  if (!foundDataEnd) {
    return { error: "Truncated DATA; section (missing ENDSEC;)." };
  }
  pos = skipWsAndComments(text, pos);
  if (pos < 0 || !/^END-ISO-10303-21\s*;/i.test(text.slice(pos))) {
    return { error: "Truncated STEP file (missing END-ISO-10303-21;)." };
  }

  return { header, entities, maxId, styledByTarget, hasMdGpr };
}

function findSectionEnd(text: string, from: number): { keywordStart: number; afterSemicolon: number } | null {
  const n = text.length;
  for (let i = from; i < n; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 39) {
      i++;
      while (i < n) {
        if (text.charCodeAt(i) === 39) {
          if (text.charCodeAt(i + 1) === 39) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    if (ch === 69 || ch === 101) {
      const m = /^ENDSEC\s*;/i.exec(text.slice(i));
      if (m) return { keywordStart: i, afterSemicolon: i + m[0].length };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Unit context resolution
// ---------------------------------------------------------------------------

function resolveLengthUnitScaleToMm(
  unitId: number,
  entities: Map<number, StepEntity>,
  visited = new Set<number>(),
): number | string {
  if (visited.has(unitId)) return `Cyclic unit reference at #${unitId}.`;
  visited.add(unitId);
  const ent = entities.get(unitId);
  if (!ent) return `Dangling unit reference #${unitId}.`;

  const siPart = ent.isComplex
    ? ent.complexParts?.find((p) => p.type === "SI_UNIT")
    : ent.type === "SI_UNIT"
      ? { type: ent.type, argsText: ent.argsText }
      : undefined;
  const convPart = ent.isComplex
    ? ent.complexParts?.find((p) => p.type === "CONVERSION_BASED_UNIT")
    : ent.type === "CONVERSION_BASED_UNIT"
      ? { type: ent.type, argsText: ent.argsText }
      : undefined;

  if (convPart) {
    const args = parseArgs(convPart.argsText);
    const factorRef = args?.[1];
    if (factorRef?.kind !== "ref") {
      return `Invalid CONVERSION_BASED_UNIT factor at #${unitId}.`;
    }
    const measEnt = entities.get(factorRef.id);
    if (!measEnt || measEnt.type !== "LENGTH_MEASURE_WITH_UNIT") {
      return `Unsupported conversion unit measure at #${factorRef.id}.`;
    }
    const mArgs = parseArgs(measEnt.argsText);
    const valArg = mArgs?.[0];
    const baseRef = mArgs?.[1];
    const factor =
      valArg?.kind === "num"
        ? valArg.value
        : valArg?.kind === "typed" && valArg.items[0]?.kind === "num"
          ? valArg.items[0].value
          : NaN;
    if (!Number.isFinite(factor) || factor <= 0 || baseRef?.kind !== "ref") {
      return `Invalid LENGTH_MEASURE_WITH_UNIT at #${factorRef.id}.`;
    }
    const baseScale = resolveLengthUnitScaleToMm(baseRef.id, entities, visited);
    if (typeof baseScale === "string") return baseScale;
    return factor * baseScale;
  }

  if (siPart) {
    const args = parseArgs(siPart.argsText);
    if (!args || args.length < 2) return `Malformed SI_UNIT at #${unitId}.`;
    const prefixArg = args[0];
    const nameArg = args[1];
    if (nameArg.kind !== "enum" || nameArg.value !== "METRE") {
      return `Unsupported SI length unit '${nameArg.kind === "enum" ? nameArg.value : "unknown"}' at #${unitId}.`;
    }
    let prefixScale = 1;
    if (prefixArg.kind === "enum") {
      const s = SI_PREFIX_SCALE[prefixArg.value];
      if (!s) return `Unsupported SI unit prefix '${prefixArg.value}' at #${unitId}.`;
      prefixScale = s;
    } else if (prefixArg.kind !== "empty") {
      return `Invalid SI unit prefix at #${unitId}.`;
    }
    return prefixScale * 1000;
  }

  return `Unsupported length unit entity #${unitId}.`;
}

function isLengthUnitEntity(ent: StepEntity): boolean {
  if (ent.type === "LENGTH_UNIT") return true;
  return Boolean(ent.isComplex && ent.complexParts?.some((p) => p.type === "LENGTH_UNIT"));
}

function resolveContextUnitScale(
  contextId: number,
  entities: Map<number, StepEntity>,
): number | string {
  const ctx = entities.get(contextId);
  if (!ctx) return `Dangling geometric representation context #${contextId}.`;
  const unitCtx = ctx.isComplex
    ? ctx.complexParts?.find((p) => p.type === "GLOBAL_UNIT_ASSIGNED_CONTEXT")
    : ctx.type === "GLOBAL_UNIT_ASSIGNED_CONTEXT"
      ? { type: ctx.type, argsText: ctx.argsText }
      : undefined;
  if (!unitCtx) {
    return `Representation context #${contextId} lacks GLOBAL_UNIT_ASSIGNED_CONTEXT.`;
  }
  const args = parseArgs(unitCtx.argsText);
  const list = args?.[0];
  if (list?.kind !== "list") {
    return `Malformed GLOBAL_UNIT_ASSIGNED_CONTEXT at #${contextId}.`;
  }
  const scales: number[] = [];
  for (const item of list.items) {
    if (item.kind !== "ref") continue;
    const uEnt = entities.get(item.id);
    if (!uEnt) return `Dangling unit reference #${item.id} in context #${contextId}.`;
    if (isLengthUnitEntity(uEnt)) {
      const scale = resolveLengthUnitScaleToMm(item.id, entities);
      if (typeof scale === "string") return scale;
      scales.push(scale);
    }
  }
  if (scales.length === 0) {
    return `No LENGTH_UNIT found in representation context #${contextId}.`;
  }
  const first = scales[0];
  for (let i = 1; i < scales.length; i++) {
    if (Math.abs(scales[i] - first) > 1e-12 * Math.max(1, first)) {
      return `Ambiguous conflicting length units in context #${contextId}.`;
    }
  }
  return first;
}

// ---------------------------------------------------------------------------
// Geometry transform readers (AXIS2_PLACEMENT_3D & CARTESIAN_TRANSFORMATION_OPERATOR_3D)
// ---------------------------------------------------------------------------

function readCartesianPoint(
  id: number,
  entities: Map<number, StepEntity>,
  unitScaleToMm: number,
): Vec3 | string {
  const ent = entities.get(id);
  if (!ent || ent.type !== "CARTESIAN_POINT") {
    return `Expected CARTESIAN_POINT at #${id}.`;
  }
  const args = parseArgs(ent.argsText);
  const coords = args?.[1];
  if (coords?.kind !== "list" || coords.items.length !== 3) {
    return `Invalid CARTESIAN_POINT coordinates at #${id}.`;
  }
  const vals = coords.items.map((it) => (it.kind === "num" ? it.value : NaN));
  if (!vals.every(Number.isFinite)) {
    return `Non-finite CARTESIAN_POINT coordinates at #${id}.`;
  }
  return [vals[0] * unitScaleToMm, vals[1] * unitScaleToMm, vals[2] * unitScaleToMm];
}

function readDirection(id: number, entities: Map<number, StepEntity>): Vec3 | string {
  const ent = entities.get(id);
  if (!ent || ent.type !== "DIRECTION") {
    return `Expected DIRECTION at #${id}.`;
  }
  const args = parseArgs(ent.argsText);
  const ratios = args?.[1];
  if (ratios?.kind !== "list" || ratios.items.length !== 3) {
    return `Invalid DIRECTION ratios at #${id}.`;
  }
  const vals = ratios.items.map((it) => (it.kind === "num" ? it.value : NaN));
  if (!vals.every(Number.isFinite)) {
    return `Non-finite DIRECTION ratios at #${id}.`;
  }
  const n = vecNorm([vals[0], vals[1], vals[2]]);
  if (!n) return `Zero-length DIRECTION at #${id}.`;
  return n;
}

function readAxis2Placement3D(
  id: number,
  entities: Map<number, StepEntity>,
  unitScaleToMm: number,
): Float64Array | string {
  const ent = entities.get(id);
  if (!ent || ent.type !== "AXIS2_PLACEMENT_3D") {
    return `Expected AXIS2_PLACEMENT_3D at #${id}.`;
  }
  const args = parseArgs(ent.argsText);
  if (!args || args.length < 2 || args[1].kind !== "ref") {
    return `Invalid AXIS2_PLACEMENT_3D location at #${id}.`;
  }
  const origin = readCartesianPoint(args[1].id, entities, unitScaleToMm);
  if (typeof origin === "string") return origin;

  let z: Vec3 = [0, 0, 1];
  if (args[2]?.kind === "ref") {
    const dir = readDirection(args[2].id, entities);
    if (typeof dir === "string") return dir;
    z = dir;
  } else if (args[2] && args[2].kind !== "empty") {
    return `Invalid AXIS2_PLACEMENT_3D axis at #${id}.`;
  }

  let x: Vec3;
  if (args[3]?.kind === "ref") {
    const refDir = readDirection(args[3].id, entities);
    if (typeof refDir === "string") return refDir;
    const ortho = vecNorm(vecSubScaled(refDir, z, vecDot(refDir, z)));
    if (!ortho) return `Collinear AXIS2_PLACEMENT_3D axes at #${id}.`;
    x = ortho;
  } else if (!args[3] || args[3].kind === "empty") {
    const fallback: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const ortho = vecNorm(vecSubScaled(fallback, z, vecDot(fallback, z)));
    if (!ortho) return `Degenerate AXIS2_PLACEMENT_3D basis at #${id}.`;
    x = ortho;
  } else {
    return `Invalid AXIS2_PLACEMENT_3D ref_direction at #${id}.`;
  }
  const y = vecCross(z, x);

  const m = mat4Identity();
  m[0] = x[0]; m[1] = x[1]; m[2] = x[2];
  m[4] = y[0]; m[5] = y[1]; m[6] = y[2];
  m[8] = z[0]; m[9] = z[1]; m[10] = z[2];
  m[12] = origin[0]; m[13] = origin[1]; m[14] = origin[2];
  return m;
}

function readCartesianTransformOperator3D(
  id: number,
  entities: Map<number, StepEntity>,
  unitScaleToMm: number,
): Float64Array | string {
  const ent = entities.get(id);
  if (!ent) return `Dangling transformation operator #${id}.`;
  const isUniform = ent.type === "CARTESIAN_TRANSFORMATION_OPERATOR_3D_UNIFORM";
  if (ent.type !== "CARTESIAN_TRANSFORMATION_OPERATOR_3D" && !isUniform) {
    return `Unsupported transformation operator type '${ent.type}' at #${id}.`;
  }
  const args = parseArgs(ent.argsText);
  if (!args || args.length < 5) {
    return `Malformed CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }
  // (name, description, axis1, axis2, local_origin, scale, axis3)
  const axis1Arg = args[2];
  const axis2Arg = args[3];
  const originArg = args[4];
  const scaleArg = args[5];
  const axis3Arg = args[6];

  if (originArg.kind !== "ref") {
    return `Invalid local_origin in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }
  const origin = readCartesianPoint(originArg.id, entities, unitScaleToMm);
  if (typeof origin === "string") return origin;

  let scale = 1;
  if (scaleArg?.kind === "num") {
    scale = scaleArg.value;
    if (!Number.isFinite(scale) || scale <= 0) {
      return `Invalid scale factor ${scale} in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
    }
  } else if (scaleArg && scaleArg.kind !== "empty") {
    return `Unsupported scale argument in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }

  let a1: Vec3 | null = null;
  let a2: Vec3 | null = null;
  let a3: Vec3 | null = null;
  if (axis1Arg.kind === "ref") {
    const d = readDirection(axis1Arg.id, entities);
    if (typeof d === "string") return d;
    a1 = d;
  } else if (axis1Arg.kind !== "empty") {
    return `Invalid axis1 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }
  if (axis2Arg.kind === "ref") {
    const d = readDirection(axis2Arg.id, entities);
    if (typeof d === "string") return d;
    a2 = d;
  } else if (axis2Arg.kind !== "empty") {
    return `Invalid axis2 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }
  if (axis3Arg?.kind === "ref") {
    const d = readDirection(axis3Arg.id, entities);
    if (typeof d === "string") return d;
    a3 = d;
  } else if (axis3Arg && axis3Arg.kind !== "empty") {
    return `Invalid axis3 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
  }

  // ISO 10303-42 derived axis rules (preserving handedness when axis3 is given).
  if (!a1 && !a2 && !a3) {
    a1 = [1, 0, 0];
    a2 = [0, 1, 0];
    a3 = [0, 0, 1];
  } else {
    if (!a1) {
      if (a3) {
        const fb: Vec3 = Math.abs(a3[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        a1 = vecNorm(vecSubScaled(fb, a3, vecDot(fb, a3)));
      } else if (a2) {
        const fb: Vec3 = Math.abs(a2[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
        a1 = vecNorm(vecCross(a2, fb));
      } else {
        a1 = [1, 0, 0];
      }
      if (!a1) return `Degenerate axis1 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
    }
    if (!a3) {
      if (a2) {
        a3 = vecNorm(vecCross(a1, a2));
        if (!a3) return `Collinear axes in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
      } else {
        const fb: Vec3 = Math.abs(a1[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
        a3 = vecNorm(vecSubScaled(fb, a1, vecDot(fb, a1)));
        if (!a3) return `Degenerate axis3 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
      }
    }
    if (!a2) {
      a2 = vecNorm(vecCross(a3, a1));
      if (!a2) return `Collinear axis1/axis3 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
    } else {
      const ortho2 = vecNorm(vecSubScaled(a2, a1, vecDot(a2, a1)));
      if (!ortho2) return `Collinear axis1/axis2 in CARTESIAN_TRANSFORMATION_OPERATOR_3D at #${id}.`;
      a2 = ortho2;
      // Preserve sign of axis3 so left-handed (mirrored) operators keep det < 0.
      const normal = vecCross(a1, a2);
      const sign = vecDot(normal, a3) < 0 ? -1 : 1;
      a3 = [normal[0] * sign, normal[1] * sign, normal[2] * sign];
    }
  }

  const m = mat4Identity();
  m[0] = a1[0] * scale; m[1] = a1[1] * scale; m[2] = a1[2] * scale;
  m[4] = a2[0] * scale; m[5] = a2[1] * scale; m[6] = a2[2] * scale;
  m[8] = a3[0] * scale; m[9] = a3[1] * scale; m[10] = a3[2] * scale;
  m[12] = origin[0]; m[13] = origin[1]; m[14] = origin[2];
  return m;
}

// ---------------------------------------------------------------------------
// Face counting & transitive entity closure
// ---------------------------------------------------------------------------

function countFacesInSolidOrShell(
  id: number,
  entities: Map<number, StepEntity>,
  visited: Set<number>,
  depth: number,
): number | string {
  if (depth > 16) return `Excessive shell nesting depth at #${id}.`;
  if (visited.has(id)) return 0;
  visited.add(id);
  const ent = entities.get(id);
  if (!ent) return `Dangling geometry entity reference #${id}.`;

  if (ent.type === "CLOSED_SHELL" || ent.type === "OPEN_SHELL" || ent.type === "ORIENTED_CLOSED_SHELL") {
    const args = parseArgs(ent.argsText);
    if (!args) return `Malformed ${ent.type} at #${id}.`;
    if (ent.type === "ORIENTED_CLOSED_SHELL") {
      const shellArg = args[2];
      if (shellArg?.kind !== "ref") return `Invalid ORIENTED_CLOSED_SHELL at #${id}.`;
      return countFacesInSolidOrShell(shellArg.id, entities, visited, depth + 1);
    }
    const facesList = args[1];
    if (facesList?.kind !== "list") return `Invalid face list in ${ent.type} at #${id}.`;
    let count = 0;
    for (const f of facesList.items) {
      if (f.kind !== "ref" || !entities.has(f.id)) {
        return `Dangling face reference in ${ent.type} at #${id}.`;
      }
      count++;
    }
    return count;
  }

  if (ent.type === "MANIFOLD_SOLID_BREP" || ent.type === "FACETED_BREP") {
    const args = parseArgs(ent.argsText);
    const shellRef = args?.[1];
    if (shellRef?.kind !== "ref") return `Invalid ${ent.type} shell reference at #${id}.`;
    return countFacesInSolidOrShell(shellRef.id, entities, visited, depth + 1);
  }

  if (ent.type === "BREP_WITH_VOIDS") {
    const args = parseArgs(ent.argsText);
    const outerRef = args?.[1];
    const voidsList = args?.[2];
    if (outerRef?.kind !== "ref" || voidsList?.kind !== "list") {
      return `Invalid BREP_WITH_VOIDS at #${id}.`;
    }
    const outer = countFacesInSolidOrShell(outerRef.id, entities, visited, depth + 1);
    if (typeof outer === "string") return outer;
    let total = outer;
    for (const v of voidsList.items) {
      if (v.kind !== "ref") return `Invalid void shell reference in BREP_WITH_VOIDS at #${id}.`;
      const vc = countFacesInSolidOrShell(v.id, entities, visited, depth + 1);
      if (typeof vc === "string") return vc;
      total += vc;
    }
    return total;
  }

  if (ent.type === "SHELL_BASED_SURFACE_MODEL") {
    const args = parseArgs(ent.argsText);
    const list = args?.[1];
    if (list?.kind !== "list") return `Invalid SHELL_BASED_SURFACE_MODEL at #${id}.`;
    let total = 0;
    for (const s of list.items) {
      if (s.kind !== "ref") return `Invalid shell in SHELL_BASED_SURFACE_MODEL at #${id}.`;
      const sc = countFacesInSolidOrShell(s.id, entities, visited, depth + 1);
      if (typeof sc === "string") return sc;
      total += sc;
    }
    return total;
  }

  return 0;
}

function collectTransitiveClosure(
  seeds: number[],
  parsed: ParsedStepFile,
  includeStyledItems: boolean,
): Set<number> | string {
  const included = new Set<number>();
  const queue: number[] = [...seeds];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (included.has(id)) continue;
    const ent = parsed.entities.get(id);
    if (!ent) return `Dangling entity reference #${id}.`;
    included.add(id);
    for (const ref of ent.refs) {
      if (!parsed.entities.has(ref)) {
        return `Dangling entity reference #${ref} from #${id} (${ent.type}).`;
      }
      if (!included.has(ref)) queue.push(ref);
    }
    if (includeStyledItems) {
      const styled = parsed.styledByTarget.get(id);
      if (styled) {
        for (const sId of styled) {
          if (!included.has(sId)) queue.push(sId);
        }
      }
    }
  }
  return included;
}

// ---------------------------------------------------------------------------
// Internal representation metadata
// ---------------------------------------------------------------------------

interface RepInfo {
  id: number;
  type: string;
  items: number[];
  contextId: number;
  unitScaleToMm: number;
  solidItems: number[];
  mappedItems: number[];
  hasOwnGeometry: boolean;
}

interface NauoEdge {
  nauoId: number;
  name: string;
  parentPdId: number;
  childPdId: number;
  pdsIds: number[];
}

interface CdsrLink {
  cdsrId: number;
  pdsId: number;
  rep1Id: number;
  rep2Id: number;
  transformId: number;
  transformType: "ITEM_DEFINED_TRANSFORMATION" | "CARTESIAN_TRANSFORMATION_OPERATOR_3D";
}

function readProductName(
  pdId: number,
  entities: Map<number, StepEntity>,
): string {
  const pd = entities.get(pdId);
  if (!pd) return "";
  const pdArgs = parseArgs(pd.argsText);
  const pdfRef = pdArgs?.[2];
  if (pdfRef?.kind !== "ref") return "";
  const pdf = entities.get(pdfRef.id);
  if (!pdf) return "";
  const pdfArgs = parseArgs(pdf.argsText);
  const prodRef = pdfArgs?.[2];
  if (prodRef?.kind !== "ref") return "";
  const prod = entities.get(prodRef.id);
  if (!prod || prod.type !== "PRODUCT") return "";
  const prodArgs = parseArgs(prod.argsText);
  const name = prodArgs?.[1]?.kind === "str" ? prodArgs[1].value : "";
  const idStr = prodArgs?.[0]?.kind === "str" ? prodArgs[0].value : "";
  return unbroken(name || idStr);
}

function emitDefinitionStepBytes(
  parsed: ParsedStepFile,
  rep: RepInfo,
  name: string,
  ownerSdrId: number | undefined,
  ownerPdId: number | undefined,
  ownerApdIds: number[],
): { entityIds: number[]; stepBytes: Uint8Array } | string {
  const seeds: number[] = [rep.id, ...ownerApdIds];
  if (ownerPdId !== undefined) {
    // Include product metadata chain (PD -> PDF -> PRODUCT -> contexts) without
    // traversing sibling assembly reps.
    const pd = parsed.entities.get(ownerPdId);
    if (pd) seeds.push(ownerPdId);
  }

  // If the SDR already points directly to this geometry rep, include it as-is.
  const ownerSdr = ownerSdrId !== undefined ? parsed.entities.get(ownerSdrId) : undefined;
  const sdrArgs = ownerSdr ? parseArgs(ownerSdr.argsText) : null;
  const sdrTargetsRep = sdrArgs?.[1]?.kind === "ref" && sdrArgs[1].id === rep.id;
  if (ownerSdrId !== undefined && sdrTargetsRep) {
    seeds.push(ownerSdrId);
    if (sdrArgs?.[0]?.kind === "ref") seeds.push(sdrArgs[0].id);
  }

  const closed = collectTransitiveClosure(seeds, parsed, true);
  if (typeof closed === "string") return closed;

  // Never keep stray NAUO/CDSR or parent reps inside a standalone definition.
  const entityIds = [...closed].sort((a, b) => a - b);
  const lines: string[] = [];
  for (const id of entityIds) {
    lines.push(parsed.entities.get(id)!.raw);
  }

  let nextId = parsed.maxId + 1;

  // Synthesize minimal SDR -> PDS -> PD -> PDF -> PRODUCT wrapper if the rep
  // didn't already have a direct SDR (e.g. SRR-linked rep or MAPPED_ITEM target).
  if (!sdrTargetsRep) {
    const safeName = name.replaceAll("'", "''");
    if (ownerPdId !== undefined && closed.has(ownerPdId)) {
      const pdsId = nextId++;
      const sdrId = nextId++;
      lines.push(`#${pdsId} = PRODUCT_DEFINITION_SHAPE('','',#${ownerPdId});`);
      lines.push(`#${sdrId} = SHAPE_DEFINITION_REPRESENTATION(#${pdsId},#${rep.id});`);
    } else {
      const acId = nextId++;
      const apdId = nextId++;
      const pcId = nextId++;
      const pdcId = nextId++;
      const prodId = nextId++;
      const pdfId = nextId++;
      const pdId = nextId++;
      const pdsId = nextId++;
      const sdrId = nextId++;
      lines.push(`#${acId} = APPLICATION_CONTEXT('core data for automotive mechanical design processes');`);
      lines.push(`#${apdId} = APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#${acId});`);
      lines.push(`#${pcId} = PRODUCT_CONTEXT('',#${acId},'mechanical');`);
      lines.push(`#${pdcId} = PRODUCT_DEFINITION_CONTEXT('part definition',#${acId},'design');`);
      lines.push(`#${prodId} = PRODUCT('${safeName}','${safeName}','',(#${pcId}));`);
      lines.push(`#${pdfId} = PRODUCT_DEFINITION_FORMATION('','',#${prodId});`);
      lines.push(`#${pdId} = PRODUCT_DEFINITION('design','',#${pdfId},#${pdcId});`);
      lines.push(`#${pdsId} = PRODUCT_DEFINITION_SHAPE('','',#${pdId});`);
      lines.push(`#${sdrId} = SHAPE_DEFINITION_REPRESENTATION(#${pdsId},#${rep.id});`);
    }
  }

  // Emit a scoped MDGPR so OCCT attaches preserved STYLED_ITEM colors to this sub-file.
  const styledIds = entityIds.filter((id) => {
    const t = parsed.entities.get(id)!.type;
    return t === "STYLED_ITEM" || t === "OVER_RIDING_STYLED_ITEM";
  });
  if (styledIds.length > 0) {
    const mdgprId = nextId++;
    const refList = styledIds.map((id) => `#${id}`).join(",");
    lines.push(
      `#${mdgprId} = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(${refList}),#${rep.contextId});`,
    );
  }

  const out = `ISO-10303-21;\nHEADER;\n${parsed.header}\nENDSEC;\nDATA;\n${lines.join("\n")}\nENDSEC;\nEND-ISO-10303-21;\n`;
  return { entityIds, stepBytes: new TextEncoder().encode(out) };
}

// ---------------------------------------------------------------------------
// Public API: planStepSplit
// ---------------------------------------------------------------------------

export function planStepSplit(bytes: Uint8Array): SplitPlan {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { splittable: false, reason: "Empty or invalid STEP input bytes." };
  }
  if (partsElsewhere(bytes)) {
    return { splittable: false, reason: "STEP assembly references external part files." };
  }

  const parsedResult = scanPart21(bytes);
  if ("error" in parsedResult) {
    return { splittable: false, reason: parsedResult.error };
  }
  const parsed: ParsedStepFile = parsedResult;

  const { entities } = parsed;

  // Reject external references and unsupported representation/item types.
  const reps = new Map<number, RepInfo>();
  const repUnitCache = new Map<number, number>();
  const productDefs = new Set<number>();
  const pdToSdrs = new Map<number, Array<{ sdrId: number; repId: number }>>();
  const srrEdges = new Map<number, number[]>();
  const nauos: NauoEdge[] = [];
  const pdsToOwner = new Map<number, number>();
  const pdsToNauo = new Map<number, number>();
  const cdsrsByPds = new Map<number, CdsrLink[]>();
  const apdIds: number[] = [];
  const allSolidIds = new Set<number>();
  const allMappedItems = new Map<number, { sourceId: number; targetId: number }>();

  for (const [id, ent] of entities) {
    if (EXTERNAL_REF_TYPES.has(ent.type)) {
      return { splittable: false, reason: `STEP file contains external reference entity ${ent.type} (#${id}).` };
    }
    if (UNSUPPORTED_REP_TYPES.has(ent.type)) {
      return { splittable: false, reason: `Unsupported representation type ${ent.type} (#${id}).` };
    }
    if (UNSUPPORTED_ITEM_TYPES.has(ent.type)) {
      return { splittable: false, reason: `Unsupported wireframe/curve geometry item ${ent.type} (#${id}).` };
    }
    if (SOLID_ITEM_TYPES.has(ent.type)) {
      allSolidIds.add(id);
    }
    if (ent.type === "APPLICATION_PROTOCOL_DEFINITION") {
      apdIds.push(id);
    }
    if (ent.type === "PRODUCT_DEFINITION" || ent.type === "PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS") {
      productDefs.add(id);
    }
    if (ent.type === "MAPPED_ITEM") {
      const args = parseArgs(ent.argsText);
      const src = args?.[1];
      const tgt = args?.[2];
      if (src?.kind !== "ref" || tgt?.kind !== "ref") {
        return { splittable: false, reason: `Malformed MAPPED_ITEM (#${id}).` };
      }
      allMappedItems.set(id, { sourceId: src.id, targetId: tgt.id });
    }
  }

  // Parse representations and resolve unit contexts strictly.
  for (const [id, ent] of entities) {
    if (ent.type !== "SHAPE_REPRESENTATION" && !GEOMETRY_REP_TYPES.has(ent.type)) continue;
    const args = parseArgs(ent.argsText);
    if (!args || args.length < 3 || args[1].kind !== "list" || args[2].kind !== "ref") {
      return { splittable: false, reason: `Malformed ${ent.type} (#${id}).` };
    }
    const contextId = args[2].id;
    let unitScaleToMm = repUnitCache.get(contextId);
    if (unitScaleToMm === undefined) {
      const resolved = resolveContextUnitScale(contextId, entities);
      if (typeof resolved === "string") {
        return { splittable: false, reason: resolved };
      }
      unitScaleToMm = resolved;
      repUnitCache.set(contextId, unitScaleToMm);
    }
    const items: number[] = [];
    const solidItems: number[] = [];
    const mappedItems: number[] = [];
    for (const it of args[1].items) {
      if (it.kind !== "ref" || !entities.has(it.id)) {
        return { splittable: false, reason: `Dangling representation item reference in #${id}.` };
      }
      items.push(it.id);
      const itemEnt = entities.get(it.id)!;
      if (SOLID_ITEM_TYPES.has(itemEnt.type)) solidItems.push(it.id);
      if (itemEnt.type === "MAPPED_ITEM") mappedItems.push(it.id);
    }
    reps.set(id, {
      id,
      type: ent.type,
      items,
      contextId,
      unitScaleToMm,
      solidItems,
      mappedItems,
      hasOwnGeometry: solidItems.length > 0,
    });
  }

  // Map PRODUCT_DEFINITION_SHAPE -> owner (PD or NAUO)
  for (const [id, ent] of entities) {
    if (ent.type !== "PRODUCT_DEFINITION_SHAPE") continue;
    const args = parseArgs(ent.argsText);
    const owner = args?.[2];
    if (owner?.kind !== "ref") {
      return { splittable: false, reason: `Malformed PRODUCT_DEFINITION_SHAPE (#${id}).` };
    }
    pdsToOwner.set(id, owner.id);
  }

  // Map NEXT_ASSEMBLY_USAGE_OCCURRENCE
  const pdsListByNauo = new Map<number, number[]>();
  for (const [pdsId, ownerId] of pdsToOwner) {
    const owner = entities.get(ownerId);
    if (owner?.type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      pdsToNauo.set(pdsId, ownerId);
      const list = pdsListByNauo.get(ownerId);
      if (list) list.push(pdsId);
      else pdsListByNauo.set(ownerId, [pdsId]);
    }
  }

  for (const [id, ent] of entities) {
    if (ent.type !== "NEXT_ASSEMBLY_USAGE_OCCURRENCE") continue;
    const args = parseArgs(ent.argsText);
    if (!args || args.length < 5 || args[3].kind !== "ref" || args[4].kind !== "ref") {
      return { splittable: false, reason: `Malformed NEXT_ASSEMBLY_USAGE_OCCURRENCE (#${id}).` };
    }
    const name = (args[1].kind === "str" ? args[1].value : "") || (args[0].kind === "str" ? args[0].value : "");
    nauos.push({
      nauoId: id,
      name: unbroken(name),
      parentPdId: args[3].id,
      childPdId: args[4].id,
      pdsIds: pdsListByNauo.get(id) ?? [],
    });
  }

  // Map SHAPE_DEFINITION_REPRESENTATION
  for (const [id, ent] of entities) {
    if (ent.type !== "SHAPE_DEFINITION_REPRESENTATION") continue;
    const args = parseArgs(ent.argsText);
    if (!args || args.length < 2 || args[0].kind !== "ref" || args[1].kind !== "ref") {
      return { splittable: false, reason: `Malformed SHAPE_DEFINITION_REPRESENTATION (#${id}).` };
    }
    const pdId = pdsToOwner.get(args[0].id);
    if (pdId === undefined) continue;
    if (!reps.has(args[1].id)) {
      return { splittable: false, reason: `Unsupported or dangling shape representation #${args[1].id} in SDR #${id}.` };
    }
    const list = pdToSdrs.get(pdId);
    if (list) list.push({ sdrId: id, repId: args[1].id });
    else pdToSdrs.set(pdId, [{ sdrId: id, repId: args[1].id }]);
  }

  // Track complex entity IDs validated as CDSR relationship links.
  const validatedCdsrRelIds = new Set<number>();

  // Map plain SHAPE_REPRESENTATION_RELATIONSHIP and validate CDSR relationship entities
  for (const [id, ent] of entities) {
    if (ent.type === "SHAPE_REPRESENTATION_RELATIONSHIP") {
      const args = parseArgs(ent.argsText);
      if (!args || args.length < 4 || args[2].kind !== "ref" || args[3].kind !== "ref") {
        return { splittable: false, reason: `Malformed SHAPE_REPRESENTATION_RELATIONSHIP (#${id}).` };
      }
      const [a, b] = [args[2].id, args[3].id];
      const la = srrEdges.get(a);
      if (la) la.push(b);
      else srrEdges.set(a, [b]);
      const lb = srrEdges.get(b);
      if (lb) lb.push(a);
      else srrEdges.set(b, [a]);
    } else if (ent.type === "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") {
      const args = parseArgs(ent.argsText);
      if (!args || args.length < 2 || args[0].kind !== "ref" || args[1].kind !== "ref") {
        return { splittable: false, reason: `Malformed CONTEXT_DEPENDENT_SHAPE_REPRESENTATION (#${id}).` };
      }
      const relId = args[0].id;
      const pdsId = args[1].id;
      const relEnt = entities.get(relId);
      if (!relEnt) {
        return { splittable: false, reason: `Dangling representation relationship #${relId} in CDSR #${id}.` };
      }
      let rep1Id: number | undefined;
      let rep2Id: number | undefined;
      let transformId: number | undefined;

      if (relEnt.isComplex && relEnt.complexParts) {
        validatedCdsrRelIds.add(relId);
        const allowed = new Set([
          "REPRESENTATION_RELATIONSHIP",
          "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION",
          "SHAPE_REPRESENTATION_RELATIONSHIP",
        ]);
        if (relEnt.complexParts.some((p) => !allowed.has(p.type))) {
          return { splittable: false, reason: `Unsupported complex entity on transformation link #${relId}.` };
        }
        const rr = relEnt.complexParts.find((p) => p.type === "REPRESENTATION_RELATIONSHIP");
        const rrwt = relEnt.complexParts.find((p) => p.type === "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
        if (!rr || !rrwt) {
          return { splittable: false, reason: `Incomplete complex transformation relationship #${relId}.` };
        }
        const rrArgs = parseArgs(rr.argsText);
        const rrwtArgs = parseArgs(rrwt.argsText);
        if (rrArgs?.[2]?.kind !== "ref" || rrArgs?.[3]?.kind !== "ref" || rrwtArgs?.[0]?.kind !== "ref") {
          return { splittable: false, reason: `Malformed complex transformation relationship #${relId}.` };
        }
        rep1Id = rrArgs[2].id;
        rep2Id = rrArgs[3].id;
        transformId = rrwtArgs[0].id;
      } else if (
        relEnt.type === "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION" ||
        relEnt.type === "SHAPE_REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION"
      ) {
        const rArgs = parseArgs(relEnt.argsText);
        if (rArgs?.[2]?.kind !== "ref" || rArgs?.[3]?.kind !== "ref" || rArgs?.[4]?.kind !== "ref") {
          return { splittable: false, reason: `Malformed ${relEnt.type} (#${relId}).` };
        }
        rep1Id = rArgs[2].id;
        rep2Id = rArgs[3].id;
        transformId = rArgs[4].id;
      } else {
        return { splittable: false, reason: `Unsupported assembly relationship entity ${relEnt.type} (#${relId}).` };
      }

      const tEnt = entities.get(transformId);
      if (!tEnt) {
        return { splittable: false, reason: `Dangling transformation reference #${transformId}.` };
      }
      if (
        tEnt.type !== "ITEM_DEFINED_TRANSFORMATION" &&
        tEnt.type !== "CARTESIAN_TRANSFORMATION_OPERATOR_3D" &&
        tEnt.type !== "CARTESIAN_TRANSFORMATION_OPERATOR_3D_UNIFORM"
      ) {
        return { splittable: false, reason: `Unsupported transformation type ${tEnt.type} (#${transformId}).` };
      }

      const link: CdsrLink = {
        cdsrId: id,
        pdsId,
        rep1Id,
        rep2Id,
        transformId,
        transformType:
          tEnt.type === "ITEM_DEFINED_TRANSFORMATION"
            ? "ITEM_DEFINED_TRANSFORMATION"
            : "CARTESIAN_TRANSFORMATION_OPERATOR_3D",
      };
      const list = cdsrsByPds.get(pdsId);
      if (list) list.push(link);
      else cdsrsByPds.set(pdsId, [link]);
    }
  }

  // Refuse unknown complex entities involving transformation/assembly links
  // that were not already validated as a CDSR relationship entity above.
  for (const [id, ent] of entities) {
    if (!ent.isComplex || !ent.complexParts || validatedCdsrRelIds.has(id)) continue;
    const isAssemblyLink = ent.complexParts.some(
      (p) =>
        p.type.includes("REPRESENTATION_RELATIONSHIP") ||
        p.type.includes("NEXT_ASSEMBLY_USAGE") ||
        p.type.includes("CONTEXT_DEPENDENT"),
    );
    if (isAssemblyLink) {
      return { splittable: false, reason: `Unsupported complex assembly entity #${id}.` };
    }
  }

  // Helper: find all geometry reps associated with a PRODUCT_DEFINITION via SDR & plain SRR.
  const pdGeomReps = new Map<number, { rep: RepInfo; sdrId: number }[]>();
  const pdAllReps = new Map<number, Set<number>>();
  for (const pdId of productDefs) {
    const sdrs = pdToSdrs.get(pdId) ?? [];
    const seen = new Set<number>();
    const geomList: { rep: RepInfo; sdrId: number }[] = [];
    for (const { sdrId, repId } of sdrs) {
      const queue = [repId];
      while (queue.length) {
        const cur = queue.pop()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        const r = reps.get(cur);
        if (r && (r.hasOwnGeometry || r.mappedItems.length > 0)) {
          geomList.push({ rep: r, sdrId });
        }
        for (const nb of srrEdges.get(cur) ?? []) {
          if (!seen.has(nb) && reps.has(nb)) queue.push(nb);
        }
      }
    }
    pdAllReps.set(pdId, seen);
    pdGeomReps.set(pdId, geomList);
  }

  // Compute transformation matrix for a CDSR link (child -> parent in mm).
  function computeCdsrMatrix(link: CdsrLink, childPdId: number, parentPdId: number): Float64Array | string {
    const rep1 = reps.get(link.rep1Id);
    const rep2 = reps.get(link.rep2Id);
    if (!rep1 || !rep2) {
      return `CDSR #${link.cdsrId} references unknown representation #${link.rep1Id} or #${link.rep2Id}.`;
    }
    const childReps = pdAllReps.get(childPdId);
    const parentReps = pdAllReps.get(parentPdId);
    const rep1IsChild = Boolean(childReps?.has(link.rep1Id));
    const rep2IsChild = Boolean(childReps?.has(link.rep2Id));
    const rep1IsParent = Boolean(parentReps?.has(link.rep1Id));
    const rep2IsParent = Boolean(parentReps?.has(link.rep2Id));

    let childIsFirst = true;
    if (rep1IsChild && rep2IsParent) childIsFirst = true;
    else if (rep2IsChild && rep1IsParent) childIsFirst = false;
    else if (rep1IsChild && !rep2IsChild) childIsFirst = true;
    else if (rep2IsChild && !rep1IsChild) childIsFirst = false;
    else {
      return `Ambiguous representation direction in CDSR #${link.cdsrId}.`;
    }

    const tEnt = entities.get(link.transformId)!;
    if (link.transformType === "CARTESIAN_TRANSFORMATION_OPERATOR_3D") {
      const parentScale = childIsFirst ? rep2.unitScaleToMm : rep1.unitScaleToMm;
      const op = readCartesianTransformOperator3D(link.transformId, entities, parentScale);
      if (typeof op === "string") return op;
      return op;
    }

    const tArgs = parseArgs(tEnt.argsText);
    if (!tArgs || tArgs.length < 4 || tArgs[2].kind !== "ref" || tArgs[3].kind !== "ref") {
      return `Malformed ITEM_DEFINED_TRANSFORMATION (#${link.transformId}).`;
    }
    const item1Scale = rep1.unitScaleToMm;
    const item2Scale = rep2.unitScaleToMm;
    const m1 = readAxis2Placement3D(tArgs[2].id, entities, item1Scale);
    if (typeof m1 === "string") return m1;
    const m2 = readAxis2Placement3D(tArgs[3].id, entities, item2Scale);
    if (typeof m2 === "string") return m2;

    if (childIsFirst) {
      const inv1 = mat4InverseAffine(m1);
      if (!inv1) return `Singular placement matrix at #${tArgs[2].id}.`;
      return mat4Mul(m2, inv1);
    }
    const inv2 = mat4InverseAffine(m2);
    if (!inv2) return `Singular placement matrix at #${tArgs[3].id}.`;
    return mat4Mul(m1, inv2);
  }

  // Build adjacency map for NAUOs and detect cycles.
  const nauosByParent = new Map<number, NauoEdge[]>();
  const usedAsChild = new Set<number>();
  for (const edge of nauos) {
    if (!productDefs.has(edge.parentPdId) || !productDefs.has(edge.childPdId)) {
      return { splittable: false, reason: `NAUO #${edge.nauoId} references missing PRODUCT_DEFINITION.` };
    }
    const list = nauosByParent.get(edge.parentPdId);
    if (list) list.push(edge);
    else nauosByParent.set(edge.parentPdId, [edge]);
    usedAsChild.add(edge.childPdId);
  }

  // Track representations referenced purely as MAPPED_ITEM templates so their
  // standalone PRODUCT_DEFINITIONs are not emitted as extra root instances.
  const mappedTemplateRepIds = new Set<number>();
  for (const { sourceId } of allMappedItems.values()) {
    const mapEnt = entities.get(sourceId);
    if (mapEnt?.type === "REPRESENTATION_MAP") {
      const mArgs = parseArgs(mapEnt.argsText);
      if (mArgs?.[1]?.kind === "ref") mappedTemplateRepIds.add(mArgs[1].id);
    }
  }

  // Identify roots (PRODUCT_DEFINITIONs not referenced as child of any NAUO and
  // not solely serving as a MAPPED_ITEM template).
  const rootPdIds = [...productDefs]
    .filter((id) => {
      if (usedAsChild.has(id)) return false;
      const gReps = pdGeomReps.get(id) ?? [];
      const hasChildren = (nauosByParent.get(id)?.length ?? 0) > 0;
      if (
        !hasChildren &&
        gReps.length > 0 &&
        gReps.every((g) => g.rep.hasOwnGeometry && g.rep.mappedItems.length === 0 && mappedTemplateRepIds.has(g.rep.id))
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a - b);
  if (rootPdIds.length === 0 && productDefs.size > 0) {
    return { splittable: false, reason: "Cyclic assembly DAG detected (no root PRODUCT_DEFINITION)." };
  }

  // Definition cache keyed by canonical geometry representation ID (`rep_<id>`).
  const defMap = new Map<string, SplitDefinition>();
  const repFaceCountCache = new Map<number, number>();
  const occurrences: SplitOccurrence[] = [];
  const usedSolidIds = new Set<number>();
  let occSeq = 0;

  function ensureDefinition(
    rep: RepInfo,
    name: string,
    ownerSdrId?: number,
    ownerPdId?: number,
  ): SplitDefinition | string {
    const defId = `rep_${rep.id}`;
    const existing = defMap.get(defId);
    if (existing) return existing;

    let faceCount = repFaceCountCache.get(rep.id);
    if (faceCount === undefined) {
      let total = 0;
      const visited = new Set<number>();
      for (const solidId of rep.solidItems) {
        const fc = countFacesInSolidOrShell(solidId, entities, visited, 0);
        if (typeof fc === "string") return fc;
        total += fc;
        usedSolidIds.add(solidId);
      }
      faceCount = total;
      repFaceCountCache.set(rep.id, total);
    }
    if (faceCount === 0) {
      return `Geometry representation #${rep.id} contains zero faces.`;
    }

    const emitted = emitDefinitionStepBytes(parsed, rep, name, ownerSdrId, ownerPdId, apdIds);
    if (typeof emitted === "string") return emitted;

    const def: SplitDefinition = {
      defId,
      name: unbroken(name),
      entityIds: emitted.entityIds,
      faceCount,
      byteSize: emitted.stepBytes.byteLength,
      stepBytes: emitted.stepBytes,
      unitScaleToMm: rep.unitScaleToMm,
    };
    defMap.set(defId, def);
    return def;
  }

  function visitMappedItem(
    mappedItemId: number,
    callerRep: RepInfo,
    parentMatrix: Float64Array,
    path: string[],
    fallbackName: string,
    activeReps: Set<number>,
    depth: number,
  ): string | null {
    if (depth > MAX_DAG_DEPTH) {
      return `Assembly/mapping depth exceeded ${MAX_DAG_DEPTH}.`;
    }
    const mi = allMappedItems.get(mappedItemId);
    if (!mi) return `Missing MAPPED_ITEM #${mappedItemId}.`;
    const mapEnt = entities.get(mi.sourceId);
    if (!mapEnt || mapEnt.type !== "REPRESENTATION_MAP") {
      return `Invalid mapping_source #${mi.sourceId} in MAPPED_ITEM #${mappedItemId}.`;
    }
    const mapArgs = parseArgs(mapEnt.argsText);
    if (!mapArgs || mapArgs.length < 2 || mapArgs[0].kind !== "ref" || mapArgs[1].kind !== "ref") {
      return `Malformed REPRESENTATION_MAP #${mi.sourceId}.`;
    }
    const originId = mapArgs[0].id;
    const mappedRepId = mapArgs[1].id;
    if (activeReps.has(mappedRepId)) {
      return `Cyclic MAPPED_ITEM reference to representation #${mappedRepId}.`;
    }
    const mappedRep = reps.get(mappedRepId);
    if (!mappedRep) {
      return `Unsupported or dangling mapped representation #${mappedRepId}.`;
    }

    const originMat = readAxis2Placement3D(originId, entities, mappedRep.unitScaleToMm);
    if (typeof originMat === "string") return originMat;
    const invOrigin = mat4InverseAffine(originMat);
    if (!invOrigin) return `Singular mapping_origin placement #${originId}.`;

    const targetEnt = entities.get(mi.targetId);
    if (!targetEnt) return `Dangling mapping_target #${mi.targetId}.`;
    let targetMat: Float64Array | string;
    if (targetEnt.type === "AXIS2_PLACEMENT_3D") {
      targetMat = readAxis2Placement3D(mi.targetId, entities, callerRep.unitScaleToMm);
    } else if (
      targetEnt.type === "CARTESIAN_TRANSFORMATION_OPERATOR_3D" ||
      targetEnt.type === "CARTESIAN_TRANSFORMATION_OPERATOR_3D_UNIFORM"
    ) {
      targetMat = readCartesianTransformOperator3D(mi.targetId, entities, callerRep.unitScaleToMm);
    } else {
      return `Unsupported mapping_target type ${targetEnt.type} (#${mi.targetId}).`;
    }
    if (typeof targetMat === "string") return targetMat;

    const worldMat = mat4Mul(parentMatrix, mat4Mul(targetMat, invOrigin));
    activeReps.add(mappedRepId);

    if (mappedRep.hasOwnGeometry) {
      const def = ensureDefinition(mappedRep, fallbackName);
      if (typeof def === "string") return def;
      const det = mat4Det3(worldMat);
      if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
        return `Singular transform matrix for mapped occurrence of #${mappedRep.id}.`;
      }
      occurrences.push({
        id: `occ_${occSeq++}`,
        defId: def.defId,
        name: fallbackName,
        path,
        matrix: worldMat,
        mirrored: det < 0,
        unitScaleToMm: mappedRep.unitScaleToMm,
      });
    }
    for (const subMiId of mappedRep.mappedItems) {
      const err = visitMappedItem(subMiId, mappedRep, worldMat, path, fallbackName, activeReps, depth + 1);
      if (err) return err;
    }

    activeReps.delete(mappedRepId);
    return null;
  }

  function visitProduct(
    pdId: number,
    worldMat: Float64Array,
    path: string[],
    occName: string,
    activePds: Set<number>,
    depth: number,
  ): string | null {
    if (depth > MAX_DAG_DEPTH) {
      return `Assembly DAG depth exceeded ${MAX_DAG_DEPTH}.`;
    }
    if (activePds.has(pdId)) {
      return `Cyclic assembly DAG detected involving PRODUCT_DEFINITION #${pdId}.`;
    }
    activePds.add(pdId);

    const pdName = occName || readProductName(pdId, entities) || `part_${pdId}`;
    const here = path.length === 0 ? [readProductName(pdId, entities) || pdName] : path;

    // Emit occurrences for any child NAUOs first (matching OCCT traversal order).
    for (const edge of nauosByParent.get(pdId) ?? []) {
      const cdsrLinks: CdsrLink[] = [];
      for (const pdsId of edge.pdsIds) {
        const list = cdsrsByPds.get(pdsId);
        if (list) cdsrLinks.push(...list);
      }
      if (cdsrLinks.length === 0) {
        return `Assembly occurrence NAUO #${edge.nauoId} lacks CONTEXT_DEPENDENT_SHAPE_REPRESENTATION transform.`;
      }
      if (cdsrLinks.length > 1) {
        return `Ambiguous multiple CDSR transforms for NAUO #${edge.nauoId}.`;
      }
      const relMat = computeCdsrMatrix(cdsrLinks[0], edge.childPdId, pdId);
      if (typeof relMat === "string") return relMat;
      const childWorld = mat4Mul(worldMat, relMat);
      const childName = edge.name || readProductName(edge.childPdId, entities) || `part_${edge.childPdId}`;
      const err = visitProduct(edge.childPdId, childWorld, [...here, childName], childName, activePds, depth + 1);
      if (err) return err;
    }

    // Emit own geometry representations and any mapped items.
    for (const { rep, sdrId } of pdGeomReps.get(pdId) ?? []) {
      if (rep.hasOwnGeometry) {
        const defName = readProductName(pdId, entities) || pdName;
        const def = ensureDefinition(rep, defName, sdrId, pdId);
        if (typeof def === "string") return def;
        const det = mat4Det3(worldMat);
        if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
          return `Singular transform matrix for occurrence '${pdName}'.`;
        }
        occurrences.push({
          id: `occ_${occSeq++}`,
          defId: def.defId,
          name: pdName,
          path: here,
          matrix: worldMat,
          mirrored: det < 0,
          unitScaleToMm: rep.unitScaleToMm,
        });
      }
      if (rep.mappedItems.length > 0) {
        const activeReps = new Set<number>([rep.id]);
        for (const miId of rep.mappedItems) {
          const err = visitMappedItem(miId, rep, worldMat, here, pdName, activeReps, depth + 1);
          if (err) return err;
        }
      }
    }

    activePds.delete(pdId);
    return null;
  }

  for (const rootId of rootPdIds) {
    const err = visitProduct(rootId, mat4Identity(), [], "", new Set<number>(), 0);
    if (err) return { splittable: false, reason: err };
  }

  // Ensure every solid entity in the file is accounted for by an emitted definition.
  for (const solidId of allSolidIds) {
    if (!usedSolidIds.has(solidId)) {
      return {
        splittable: false,
        reason: `Unmapped top-level solid #${solidId} is not safely assignable to a unique definition.`,
      };
    }
  }

  const definitions = [...defMap.values()];
  if (definitions.length <= 1) {
    return {
      splittable: false,
      reason: "Single unique definition; splitting provides no parallelism.",
    };
  }

  const totalFaces = definitions.reduce((sum, d) => sum + d.faceCount, 0);
  const maxFaces = Math.max(...definitions.map((d) => d.faceCount));
  const maxDefShare = totalFaces > 0 ? maxFaces / totalFaces : 1;
  const uniqueDefs = definitions.length;
  const dedupRatio = occurrences.length / uniqueDefs;

  // Largest-Processing-Time-first ordering: faceCount desc, byteSize desc, defId asc.
  const lptOrder = [...definitions]
    .sort((a, b) => b.faceCount - a.faceCount || b.byteSize - a.byteSize || a.defId.localeCompare(b.defId))
    .map((d) => d.defId);

  return {
    splittable: true,
    header: parsed.header,
    definitions,
    occurrences,
    totalFaces,
    fileBytes: bytes.byteLength,
    uniqueDefs,
    dedupRatio,
    maxDefShare,
    lptOrder,
  };
}

// ---------------------------------------------------------------------------
// Public API: chooseWorkerPlan
// ---------------------------------------------------------------------------

function estimateWorkerMemMb(workers: number): number {
  return BASE_WORKER_MEM_MB + Math.max(0, workers - 1) * EXTRA_WORKER_MEM_MB;
}

export function chooseWorkerPlan(
  plan: SplitPlan,
  options: WorkerPlanOptions = {},
): WorkerPlan {
  if (!plan.splittable) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: plan.reason,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }
  if (plan.uniqueDefs < MIN_UNIQUE_DEFS) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: `Only ${plan.uniqueDefs} unique definitions (< ${MIN_UNIQUE_DEFS} crossover).`,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }
  if (plan.fileBytes < MIN_FILE_BYTES) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: `File size ${plan.fileBytes} bytes (< ${MIN_FILE_BYTES} crossover).`,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }
  if (plan.totalFaces < MIN_TOTAL_FACES) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: `Total face count ${plan.totalFaces} (< ${MIN_TOTAL_FACES} crossover).`,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }
  if (plan.maxDefShare > MAX_DEF_SHARE) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: `Skewed part distribution: largest definition holds ${(plan.maxDefShare * 100).toFixed(1)}% of faces (> ${(MAX_DEF_SHARE * 100).toFixed(0)}%).`,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }

  const defaultCores =
    typeof navigator !== "undefined" && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 4;
  const cores = Math.max(1, Math.floor(options.cores ?? defaultCores));
  const warm = Boolean(options.warm);

  let target: number;
  let tierReason: string;
  if (plan.uniqueDefs < MID_UNIQUE_DEFS) {
    target = warm ? Math.min(4, cores) : Math.min(2, cores);
    tierReason = `${plan.uniqueDefs} unique defs (10-19 tier, ${warm ? "warm" : "cold"}).`;
  } else if (plan.uniqueDefs < HIGH_UNIQUE_DEFS) {
    target = warm ? Math.min(8, cores) : Math.min(4, cores);
    tierReason = `${plan.uniqueDefs} unique defs (20-149 tier, ${warm ? "warm" : "cold"}).`;
  } else {
    target = Math.min(8, cores);
    tierReason = `${plan.uniqueDefs} unique defs (>= 150 tier, ${warm ? "warm" : "cold"}).`;
  }

  target = Math.min(target, plan.uniqueDefs);

  if (options.maxWorkers !== undefined) {
    target = Math.min(target, Math.max(1, Math.floor(options.maxWorkers)));
  }

  if (options.memoryBudgetMb !== undefined) {
    const budgetMax =
      options.memoryBudgetMb < BASE_WORKER_MEM_MB
        ? 1
        : 1 + Math.floor((options.memoryBudgetMb - BASE_WORKER_MEM_MB) / EXTRA_WORKER_MEM_MB);
    if (budgetMax < target) {
      target = Math.max(1, budgetMax);
      tierReason += ` Capped to ${target} worker${target === 1 ? "" : "s"} by ${options.memoryBudgetMb} MiB budget.`;
    }
  }

  if (target <= 1) {
    return {
      workers: 1,
      mode: "unsplit",
      reason: `Worker budget/cores limit yields 1 worker. ${tierReason}`,
      estimatedWorkerMemMb: BASE_WORKER_MEM_MB,
    };
  }

  return {
    workers: target,
    mode: "split",
    reason: tierReason,
    estimatedWorkerMemMb: estimateWorkerMemMb(target),
  };
}

// ---------------------------------------------------------------------------
// Public API: stitchSplitResults
// ---------------------------------------------------------------------------

export function stitchSplitResults(
  plan: Extract<SplitPlan, { splittable: true }>,
  defResults: Map<string, DefMeshResult>,
): { root: OcctNode; meshes: CadMesh[] } {
  const meshes: StitchedMesh[] = [];
  const root: OcctNode = { name: "", meshes: [], children: [] };
  const childMap = new WeakMap<OcctNode, Map<string, OcctNode>>();

  const getChild = (parent: OcctNode, name: string): OcctNode => {
    let map = childMap.get(parent);
    if (!map) {
      map = new Map<string, OcctNode>();
      childMap.set(parent, map);
    }
    let node = map.get(name);
    if (!node) {
      node = { name, meshes: [], children: [] };
      map.set(name, node);
      parent.children.push(node);
    }
    return node;
  };

  for (const occ of plan.occurrences) {
    const result = defResults.get(occ.defId);
    if (!result) {
      throw new Error(`Missing tessellation result for definition '${occ.defId}' (occurrence '${occ.id}').`);
    }

    const cleanPath = occ.path.map(unbroken);
    let node = root;
    if (cleanPath.length > 0) {
      if (!root.name && plan.occurrences.every((o) => unbroken(o.path[0] ?? "") === cleanPath[0])) {
        root.name = cleanPath[0];
        for (let i = 1; i < cleanPath.length - 1; i++) {
          node = getChild(node, cleanPath[i]);
        }
      } else {
        for (let i = 0; i < cleanPath.length - 1; i++) {
          node = getChild(node, cleanPath[i]);
        }
      }
    }

    const leafName = unbroken(occ.name || cleanPath[cleanPath.length - 1] || "");
    const leafNode: OcctNode = { name: leafName, meshes: [], children: [] };
    node.children.push(leafNode);

    const normalMat = result.meshes.some((m) => m.normals) ? mat3InverseTranspose(occ.matrix) : null;

    for (const defMesh of result.meshes) {
      const transformed = transformPositions(defMesh.positions, occ.matrix);
      const posCoords = compact(transformed);
      const index = new Uint32Array(defMesh.index);
      if (occ.mirrored) {
        for (let i = 0; i < index.length; i += 3) {
          const tmp = index[i + 1];
          index[i + 1] = index[i + 2];
          index[i + 2] = tmp;
        }
      }

      const attributes: StitchedMesh["attributes"] = {
        position: { array: Array.from(posCoords) },
      };

      if (defMesh.normals && normalMat) {
        const src = defMesh.normals;
        const out = new Float64Array(src.length);
        for (let i = 0; i < src.length; i += 3) {
          const nx = normalMat[0] * src[i] + normalMat[3] * src[i + 1] + normalMat[6] * src[i + 2];
          const ny = normalMat[1] * src[i] + normalMat[4] * src[i + 1] + normalMat[7] * src[i + 2];
          const nz = normalMat[2] * src[i] + normalMat[5] * src[i + 1] + normalMat[8] * src[i + 2];
          const len = Math.hypot(nx, ny, nz) || 1;
          out[i] = nx / len;
          out[i + 1] = ny / len;
          out[i + 2] = nz / len;
        }
        attributes.normal = { array: Array.from(out) };
      }

      const meshName = leafName || unbroken(defMesh.name);
      const cadMesh: StitchedMesh = {
        name: meshName,
        ...(defMesh.partOf !== undefined ? { partOf: defMesh.partOf } : {}),
        attributes,
        index: { array: Array.from(index) },
        ...(defMesh.color ? { color: [...defMesh.color] } : {}),
        ...(defMesh.brep_faces
          ? {
              brep_faces: defMesh.brep_faces.map((f) => ({
                first: f.first,
                last: f.last,
                ...(f.color !== undefined ? { color: f.color ? [...f.color] : f.color } : {}),
              })),
            }
          : {}),
      };

      const meshIdx = meshes.push(cadMesh) - 1;
      leafNode.meshes.push(meshIdx);
    }
  }

  return { root, meshes };
}
