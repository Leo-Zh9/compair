import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "IFC", extensions: ["ifc"], family: "model", group: "mesh", beta: true, place: 120,
    about: "Building objects with storey, type, shape, placement and properties. Export it from Revit or ArchiCAD.",
    limits: "IFC objects are compared with their openings cut out. Spaces, grids and annotations are counted. A file can have at most 5,000 objects. Use IFC2x3, IFC4 or IFC4.3.",
    zUp: true,
  },
];
