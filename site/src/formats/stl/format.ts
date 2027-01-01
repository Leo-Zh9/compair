import type { BrowserFormat } from "../registry.ts";
import { maxTriangles } from "../limits.ts";

export const formats: BrowserFormat[] = [
  {
    name: "STL", extensions: ["stl"], family: "model", group: "mesh", unitless: true, place: 50,
    about: "Surfaces. The file has no unit, so choose one.",
    zUp: true, triangles: true, printed: true, single: true,
    largest: { bytes: 84 + maxTriangles * 50, error: `Choose a binary STL with at most ${maxTriangles / 1e6} million triangles (about ${maxTriangles / 2e4} MB).` },
  },
];
