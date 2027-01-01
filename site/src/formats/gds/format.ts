import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "GDSII", extensions: ["gds", "gdsii", "gds2"], family: "layout", group: "structured", place: 270,
    about: "Shapes, texts and placed cells, for each cell and layer. Save OASIS as GDSII first.",
    limits: "GDSII layouts are compared for each cell and layer: shapes, paths, texts and placed cells. The same area cut into other shapes is no change. Attributes, element flags and library settings are left out and counted.",
  },
];
