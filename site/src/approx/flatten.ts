// Normalizes STEP, IGES and BREP meshes from occt-import-js into component paths.

import type { Painted } from "../formats/colors.ts";
import type { Parsed, ParsedPart } from "./diff.ts";
import type { Coordinates } from "./precision.ts";
import type { NativeBoundsEvidence } from "../formats/nativeBounds.ts";

export interface OcctNode {
  name: string;
  meshes: number[];
  children: OcctNode[];
}

export interface OcctMesh {
  name: string;
  partOf?: number;
  nativeBounds?: NativeBoundsEvidence;
  positions: Coordinates;
  index: Uint32Array;
  shape?: string;
  undrawn: number;
  faces?: number;
  painted: Painted;
}

// The kernel keeps the line breaks that a STEP file has inside a name. They are no part of it.
export const unbroken = (name: string) => name.replace(/[\r\n]+/g, "");

export function flatten(root: OcctNode, meshes: OcctMesh[]): Parsed {
  const parts: ParsedPart[] = [];
  const walk = (n: OcctNode, path: string[]) => {
    const node = unbroken(n.name);
    // A leaf component holding one solid is the part itself; with several solids it
    // is a sub-assembly that occt-import-js flattened, and its name is a parent.
    const isPart = n.children.length === 0 && n.meshes.length === 1;
    const here = node && !isPart ? [...path, node] : path;
    for (const i of n.meshes) {
      const m = meshes[i];
      if (!m || m.index.length === 0) continue;
      const name = unbroken(m.name);
      parts.push({
        name,
        node,
        partOf: m.partOf,
        unnamed: !name && !node,
        path: [...here, name || node || "unnamed"],
        ...(m.nativeBounds && { nativeBounds: m.nativeBounds }),
        positions: m.positions,
        index: m.index,
        shape: m.shape,
        undrawn: m.undrawn,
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
  return { parts };
}

export const OCCT_PARAMS = {
  linearUnit: "millimeter",
  linearDeflectionType: "absolute_value",
  linearDeflection: 0.1,
  angularDeflection: 0.5,
};
