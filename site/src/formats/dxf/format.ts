import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "ASCII DXF", extensions: ["dxf"], family: "drawing", group: "structured", place: 170,
    about: "Lines, arcs, splines, polylines and blocks in model space. Texts are counted, not compared.",
    limits: "ASCII DXF supports lines, circles, arcs, splines and lightweight polylines in model space. Texts, dimensions, leaders, filled areas, images and construction lines are left out and counted. Blocks are replaced by what they place.",
  },
];
