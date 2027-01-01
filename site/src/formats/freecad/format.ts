import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "FreeCAD", extensions: ["fcstd"], family: "model", group: "cad", place: 40,
    about: "Parts, folders, links and placement, as last saved.",
    limits: "FreeCAD files are read as they were last saved. Objects hidden in both files, colors, meshes and parts in other files are not compared.",
    zUp: true,
  },
];
