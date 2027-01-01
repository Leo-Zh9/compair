import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "COLLADA", extensions: ["dae"], family: "model", group: "mesh", place: 100,
    about: "Static meshes and placement. Textures and other poses are not compared.",
    triangles: true, fullNames: true,
  },
];
