import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "Rhino", extensions: ["3dm"], family: "model", group: "mesh", beta: true, place: 110,
    about: "Objects, layers and blocks, by the meshes that Rhino saved with them.",
    limits: "Rhino files are compared by the meshes saved in them. Surfaces without one are counted, or the file is refused. Curves, points and annotations are counted. Materials are excluded.",
    zUp: true,
  },
];
