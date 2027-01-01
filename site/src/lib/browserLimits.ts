import { browserFormats, formatForExtension } from "../formats/registry.ts";
import { extensions } from "../formats/settings.ts";

const any = (format: RegExp) => (formats: string[]) => formats.some((x) => format.test(x));
// One format can have two extensions.
const same = (ext: string) => formatForExtension(ext === "xacro" ? "urdf" : ext)?.name ?? ext;

const LIMITS: [(formats: string[]) => boolean, string][] = [
  [(formats) => formats.some((x) => formatForExtension(x)?.beta),
    "Beta types are still being tested: " + browserFormats.filter(({ beta }) => beta).map(({ name }) => name).join(", ") + ". Check important results another way."],
  [any(/^(ste?p|ige?s|brep|fcstd)$/),
    "STEP, IGES, BREP and FreeCAD files are converted to meshes. Export native CAD as STEP to retain assembly structure. Feature history and constraints are excluded."],
  [any(/^fcstd$/),
    "FreeCAD files are read as they were last saved. Objects hidden in both files, colors, meshes and parts in other files are not compared."],
  [any(/^(stl|obj|ply|brep)$/),
    "STL, OBJ, PLY and BREP default to millimeters. A single mesh loses individual part identities."],
  [(formats) => new Set(formats.map(same)).size > 1,
    "Check both units and coordinate frames before comparing different formats."],
  [any(/^(glb|gltf|dae)$/),
    "Use static GLB, glTF or DAE files. A DAE must be untextured. External resources stay unopened."],
  [any(/^3dm$/),
    "Rhino files are compared by the meshes saved in them. Surfaces without one are counted, or the file is refused. Curves, points and annotations are counted. Materials are excluded."],
  [any(/^ifc$/),
    "IFC objects are compared with their openings cut out. Spaces, grids and annotations are counted. A file can have at most 5,000 objects. Use IFC2x3, IFC4 or IFC4.3."],
  [(formats) => formats.some((x) => formatForExtension(x)?.family === "model"),
    "Surface samples can miss small changes. Tessellation, rotations and ambiguous part matches can cause false positives. Volume estimates require closed solids. Use exact STEP checks for critical geometry."],
  [any(/^(urdf|xacro)$/),
    "URDF compares declared properties. Expand Xacro first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^sdf$/),
    "SDF compares declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^xml$/),
    "MuJoCo models are compared by their declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^dxf$/),
    "ASCII DXF supports lines, circles, arcs, splines and lightweight polylines in model space. Texts, dimensions, leaders, filled areas, images and construction lines are left out and counted. Blocks are replaced by what they place."],
  [any(/^svg$/),
    "SVG outlines are sorted by layer and color. Texts and images are left out and counted. Clips, masks and filters are not applied. An SVG without a size in mm or inches is read at 96 units per inch, or 72 from Illustrator."],
  [any(/^lbrn2?$/),
    "LightBurn projects compare rectangles, ellipses, paths and groups by layer. Cut settings such as speed and power are not compared. Texts, images and polygons are left out and counted."],
  [any(/^kicad_pcb$/),
    "KiCad boards from version 5 or later are compared as they are written: footprints, pads, tracks, vias, zones, graphics and texts. Copper fills, dimensions, groups and plot settings are left out and counted."],
  [any(/^dwg$/),
    "DWG files of AutoCAD 2000 to 2018 formats are turned into DXF first and compared like one. 3D solids are refused. Texts, dimensions, leaders, filled areas, images and construction lines are left out and counted. Files go up to 20 MB."],
  [any(/^kicad_sch$/),
    "KiCad schematics from version 6 or later are compared one sheet at a time: symbols, fields, labels, wires, texts and the pins that are connected on the sheet. Other sheets are not opened."],
  [any(/^(brd|sch)$/),
    "Eagle boards and schematics from version 6 or later are compared as they are written, with all sheets: parts, pads, tracks, vias, polygons, graphics, texts, design rules, symbols, labels, wires and the pins on each net. Dimensions, airwires, library parts and view settings are left out and counted."],
  [any(/^(gds|gdsii|gds2)$/),
    "GDSII layouts are compared for each cell and layer: shapes, paths, texts and placed cells. The same area cut into other shapes is no change. Attributes, element flags and library settings are left out and counted."],
  [(formats) => formats.some((x) => /^(Gerber|Excellon)/.test(formatForExtension(x)?.name ?? "")),
    "Gerber and drill files compare one layer with the same layer: pads, tracks, areas, holes and slots. What another shape covers is listed too. Names of nets and parts, and the plating of holes, are not compared."],
];

// The limits that concern these formats, which are the file extensions of a comparison.
export const browserLimits = (formats = extensions) => LIMITS.filter(([concerns]) => concerns(formats)).map(([, text]) => text);
