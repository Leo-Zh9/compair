import { formatForExtension } from "../formats/registry.ts";
import { extensions, kind } from "../formats/settings.ts";

const any = (format: RegExp) => (formats: string[]) => formats.some((x) => format.test(x));
// One format can have two extensions.
const same = (ext: string) => formatForExtension(ext === "xacro" ? "urdf" : ext)?.name ?? ext;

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
  [any(/^svg$/),
    "SVG outlines are sorted by layer and color. Texts and images are left out and counted. Clips, masks and filters are not applied. An SVG without a size in mm or inches is read at 96 units per inch, or 72 from Illustrator."],
  [any(/^lbrn2?$/),
    "LightBurn projects compare rectangles, ellipses, paths and groups by layer. Cut settings such as speed and power are not compared. Texts, images and polygons are left out and counted."],
  [(formats) => formats.some((x) => /^(Gerber|Excellon)/.test(formatForExtension(x)?.name ?? "")),
    "Gerber and drill files compare one layer with the same layer: pads, tracks, areas, holes and slots. What another shape covers is listed too. Names of nets and parts, and the plating of holes, are not compared."],
];

// The limits that concern these formats, which are the file extensions of a comparison.
export const browserLimits = (formats = extensions) => LIMITS.filter(([concerns]) => concerns(formats)).map(([, text]) => text);
