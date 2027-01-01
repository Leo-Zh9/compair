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
  [any(/^sdf$/),
    "SDF compares declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^xml$/),
    "MuJoCo models are compared by their declared properties. Expand includes first. Referenced mesh contents and simulation behavior are excluded."],
  [any(/^dxf$/),
    "ASCII DXF supports lines, circles, arcs, splines and lightweight polylines in model space. Texts, dimensions, leaders and filled areas are left out and counted. Blocks are replaced by what they place."],
];

// The limits that concern these formats, which are the file extensions of a comparison.
export const browserLimits = (formats = extensions) => LIMITS.filter(([concerns]) => concerns(formats)).map(([, text]) => text);
