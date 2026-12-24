import type { MeshData } from "../types.ts";

// A mesh of a sample in geometry.bin: how many numbers it has, and where they start.
export interface PackedMesh {
  v: number;
  i: number;
  po: number;
  io: number;
  u16: boolean;
  marks?: { fo: number; co: number; c: number }; // what changed on a reshaped part, see MeshData
}

// Rows of a changedCuts array: triangle, 1 if changed, then two weights for each of three corners.
export const CUT = 8;
const FULL = 4095; // the weights take two bytes, and few different ones pack well: on a part of 100 mm this is 0.02 mm

export const packCuts = (cuts = new Float32Array()) => Uint16Array.from(cuts, (v, k) => (k % CUT < 2 ? v : Math.round(Math.min(1, Math.max(0, v)) * FULL)));

export const unpack = (packed: PackedMesh[], bin: ArrayBuffer): MeshData[] => packed.map((m) => ({
  positions: new Float32Array(bin, m.po, m.v * 3),
  index: m.u16 ? new Uint16Array(bin, m.io, m.i) : new Uint32Array(bin, m.io, m.i),
  ...(m.marks && {
    changedFaces: new Uint8Array(bin, m.marks.fo, m.i / 3),
    changedCuts: m.marks.c ? Float32Array.from(new Uint16Array(bin, m.marks.co, m.marks.c), (v, k) => (k % CUT < 2 ? v : v / FULL)) : undefined,
  }),
}));
