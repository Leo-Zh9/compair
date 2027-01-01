import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "STL", extensions: ["stl"], family: "model", group: "mesh", unitless: true, place: 50,
    about: "Surfaces. The file has no unit, so choose one.",
    zUp: true, triangles: true, printed: true, single: true,
    largest: { bytes: 84 + 4_000_000 * 50, error: "Choose a binary STL with at most 4 million triangles (about 200 MB)." },
  },
];
