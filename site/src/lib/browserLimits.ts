import { extensions, kind } from "../formats/settings.ts";

const any = (format: RegExp) => (formats: string[]) => formats.some((x) => format.test(x));
// One format can have two extensions.
const same = (ext: string) => ({ stp: "step", igs: "iges", gltf: "glb", xacro: "urdf" })[ext] ?? ext;

const LIMITS: [(formats: string[]) => boolean, string][] = [
  [any(/^(ste?p|ige?s|brep)$/),
    "STEP, IGES and BREP are converted to meshes. Export native CAD as STEP to retain assembly structure. Feature history and constraints are excluded."],
  [any(/^(stl|obj|brep)$/),
    "STL, OBJ and BREP default to millimeters. A single mesh loses individual part identities."],
  [(formats) => new Set(formats.map(same)).size > 1,
    "Check both units and coordinate frames before comparing different formats."],
  [any(/^(glb|gltf|dae)$/),
    "Use static GLB, glTF or DAE files. A DAE must be untextured. External resources stay unopened."],
  [(formats) => formats.some((x) => kind("." + x) === "model"),
    "Surface samples can miss small changes. Tessellation, rotations and ambiguous part matches can cause false positives. Volume estimates require closed solids. Use exact STEP checks for critical geometry."],
  [any(/^(urdf|xacro)$/),
    "URDF compares declared properties. Expand Xacro first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^dxf$/),
    "ASCII DXF supports lines, circles, arcs, splines and lightweight polylines in model space. Texts, dimensions, leaders and filled areas are left out and counted. Blocks are replaced by what they place."],
  [any(/^kicad_pcb$/),
    "KiCad boards from version 5 or later are compared as they are written: footprints, pads, tracks, vias, zones, graphics and texts. Copper fills, dimensions, groups and plot settings are left out and counted."],
  [any(/^kicad_sch$/),
    "KiCad schematics from version 6 or later are compared one sheet at a time: symbols, fields, labels, wires, texts and the pins that are connected on the sheet. Other sheets are not opened."],
  [any(/^(brd|sch)$/),
    "Eagle boards and schematics from version 6 or later are compared as they are written, with all sheets: parts, pads, tracks, vias, polygons, graphics, texts, design rules, symbols, labels, wires and the pins on each net. Dimensions, airwires, library parts and view settings are left out and counted."],
];

// The limits that concern these formats, which are the file extensions of a comparison.
export const browserLimits = (formats = extensions) => LIMITS.filter(([concerns]) => concerns(formats)).map(([, text]) => text);
