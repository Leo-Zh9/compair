import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "PLY", extensions: ["ply"], family: "model", group: "mesh", unitless: true, place: 70,
    about: "Surfaces. The file has no unit, so choose one.",
    triangles: true, printed: true, single: true,
  },
];
