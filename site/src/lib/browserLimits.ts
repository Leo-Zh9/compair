import { browserFormats, formatForExtension, last } from "../formats/registry.ts";
import { extensions } from "../formats/settings.ts";

const any = (format: RegExp) => (formats: string[]) => formats.some((x) => format.test(x));
// One format can have two extensions.
const same = (ext: string) => formatForExtension(ext === "xacro" ? "urdf" : ext)?.name ?? ext;

// Limits that several types share. The number puts them between those of the types, which stand at their own place.
type Limit = [place: number, concerns: (formats: string[]) => boolean, text: string];
const shared: Limit[] = [
  [0, (formats) => formats.some((x) => formatForExtension(x)?.beta),
    "Beta types are still being tested: " + browserFormats.filter(({ beta }) => beta).map(({ name }) => name).join(", ") + ". Also check important results yourself."],
  [5, (formats) => formats.some((x) => formatForExtension(x)?.group === "cad"),
    "STEP, IGES, BREP and FreeCAD files are converted to meshes. Export native CAD as STEP to retain assembly structure. Feature history and constraints are excluded."],
  [45, any(/^(stl|obj|ply|brep)$/),
    "STL, OBJ, PLY and BREP default to millimeters. A single mesh loses individual part identities."],
  [55, (formats) => new Set(formats.map(same)).size > 1,
    "Check both units and coordinate frames before comparing different formats."],
  [95, any(/^(glb|gltf|dae)$/),
    "Use static GLB, glTF or DAE files. Textures are not compared. External resources stay unopened."],
  [125, (formats) => formats.some((x) => formatForExtension(x)?.family === "model"),
    "Surface samples can miss small changes. Tessellation, rotations and ambiguous part matches can cause false positives. Volume estimates require closed solids. Use exact STEP checks for critical geometry."],
];
const own = browserFormats.flatMap(({ extensions, limits, limitsPlace, place = last }): Limit[] =>
  limits ? [[limitsPlace ?? place, (formats) => formats.some((x) => extensions.includes(x)), limits]] : []);
const LIMITS = [...shared, ...own].sort(([a], [b]) => a - b);

// The limits that concern these formats, which are the file extensions of a comparison.
export const browserLimits = (formats = extensions) =>
  [...new Set(LIMITS.filter(([, concerns]) => concerns(formats)).map(([, , text]) => text))];
