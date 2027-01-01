import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "AutoCAD DWG", extensions: ["dwg"], family: "drawing", group: "structured", beta: true, place: 180,
    about: "The same as DXF, from AutoCAD 2000 to 2018, up to 20 MB. 3D solids are not read.",
    limits: "DWG files of AutoCAD 2000 to 2018 formats are turned into DXF first and compared like one. 3D solids are refused. Texts, dimensions, leaders, filled areas, images and construction lines are left out and counted. Files go up to 20 MB.",
    limitsPlace: 235,
    largest: { bytes: 20 * 1024 * 1024, error: "Choose DWG files up to 20 MB each." }, // reading one can take a hundred times its size in memory
  },
];
