import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "3MF", extensions: ["3mf"], family: "model", group: "mesh", place: 80,
    about: "Build items, components and units, on all plates. Slicer settings are not compared.",
    zUp: true, triangles: true, printed: true,
  },
];
