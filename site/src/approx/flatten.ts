// Normalizes STEP, IGES and BREP meshes from occt-import-js into component paths.

import type { Painted } from "../formats/colors.ts";
import type { Parsed, ParsedPart } from "./diff.ts";
import type { Coordinates } from "./precision.ts";

export interface OcctNode {
  name: string;
  meshes: number[];
  children: OcctNode[];
}

export interface OcctMesh {
  name: string;
  partOf?: number;
  defId?: string;
  positions: Coordinates;
  index: Uint32Array;
  shape?: string;
  undrawn: number;
  torn: boolean;
  faces?: number;
  painted: Painted;
}

// The kernel keeps the line breaks that a STEP file has inside a name. They are no part of it.
export const unbroken = (name: string) => name.replace(/[\r\n]+/g, "");

export function flatten(root: OcctNode, meshes: OcctMesh[]): Parsed {
  const parts: ParsedPart[] = [];
  let empty = 0;
  const walk = (n: OcctNode, path: string[]) => {
    const node = unbroken(n.name);
    // A leaf component holding one solid is the part itself; with several solids it
    // is a sub-assembly that occt-import-js flattened, and its name is a parent.
    const isPart = n.children.length === 0 && n.meshes.length === 1;
    const here = node && !isPart ? [...path, node] : path;
    for (const i of n.meshes) {
      const m = meshes[i];
      if (!m || m.index.length === 0) {
        empty++;
        continue;
      }
      const name = unbroken(m.name);
      parts.push({
        name,
        node,
        partOf: m.partOf,
        ...(m.defId !== undefined && { defId: m.defId }),
        unnamed: !name && !node,
        path: [...here, name || node || "unnamed"],
        positions: m.positions,
        index: m.index,
        shape: m.shape,
        undrawn: m.undrawn,
        ...(m.torn && { torn: true }),
        faces: m.faces,
        painted: m.painted,
      });
    }
    for (const c of n.children) walk(c, here);
  };
  walk(root, []);
  // The file's single root assembly adds nothing to a path.
  const first = parts[0]?.path[0];
  if (first && parts.every((p) => p.path.length > 2 && p.path[0] === first)) {
    for (const p of parts) p.path = p.path.slice(1);
  }
  return { parts, ...(empty && { empty }) };
}

export type PrecisionTier = "ultra" | "high" | "standard" | "coarse";
export type PrecisionMode = "auto" | PrecisionTier;

export interface TessellationParams {
  linearUnit: "millimeter";
  linearDeflectionType: "absolute_value";
  linearDeflection: number;
  angularDeflection: number;
}

export const PRECISION_TIERS: readonly PrecisionTier[] = Object.freeze(["ultra", "high", "standard", "coarse"] as const);

export const PRECISION_PROFILES: Readonly<Record<PrecisionTier, Readonly<TessellationParams>>> = Object.freeze({
  ultra: Object.freeze({
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.01,
    angularDeflection: 0.20,
  }),
  high: Object.freeze({
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.02,
    angularDeflection: 0.25,
  }),
  standard: Object.freeze({
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.1,
    angularDeflection: 0.5,
  }),
  coarse: Object.freeze({
    linearUnit: "millimeter",
    linearDeflectionType: "absolute_value",
    linearDeflection: 0.25,
    angularDeflection: 0.70,
  }),
});

export const OCCT_PARAMS: Readonly<TessellationParams> = PRECISION_PROFILES.standard;

export function resolveOcctParams(tier: PrecisionTier = "standard"): TessellationParams {
  if (!Object.hasOwn(PRECISION_PROFILES, tier)) {
    throw new Error(`Invalid precision tier: ${String(tier)}`);
  }
  return { ...PRECISION_PROFILES[tier] };
}
