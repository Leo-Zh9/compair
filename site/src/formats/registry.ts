// Browser import families; only files from the same family can be compared.
type Family = "model" | "robot" | "drawing";
type Group = "cad" | "mesh" | "structured";

export type BrowserFormat = {
  name: string;
  extensions: readonly string[];
  family: Family;
  group: Group;
  beta?: true; // shown as Beta wherever the formats are listed
};

export const browserFormats: readonly BrowserFormat[] = [
  { name: "STEP", extensions: ["step", "stp"], family: "model", group: "cad" },
  { name: "IGES", extensions: ["iges", "igs"], family: "model", group: "cad" },
  { name: "Open CASCADE BREP", extensions: ["brep"], family: "model", group: "cad" },
  { name: "STL", extensions: ["stl"], family: "model", group: "mesh" },
  { name: "Wavefront OBJ", extensions: ["obj"], family: "model", group: "mesh" },
  { name: "3MF", extensions: ["3mf"], family: "model", group: "mesh" },
  { name: "glTF 2.0", extensions: ["glb", "gltf"], family: "model", group: "mesh" },
  { name: "COLLADA", extensions: ["dae"], family: "model", group: "mesh" },
  { name: "URDF", extensions: ["urdf"], family: "robot", group: "structured" },
  { name: "Expanded Xacro", extensions: ["xacro"], family: "robot", group: "structured" },
  { name: "ASCII DXF", extensions: ["dxf"], family: "drawing", group: "structured" },
  { name: "SVG", extensions: ["svg"], family: "drawing", group: "structured" },
  { name: "LightBurn", extensions: ["lbrn2", "lbrn"], family: "drawing", group: "structured", beta: true },
  { name: "Gerber", extensions: ["gbr", "ger", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gko", "gm1", "g1", "g2", "g3", "g4"], family: "drawing", group: "structured" },
  { name: "Excellon drill", extensions: ["drl", "xln"], family: "drawing", group: "structured" },
];

export const extensions = browserFormats.flatMap((format) => format.extensions);

export function formatForExtension(extension: string) {
  return browserFormats.find((format) => format.extensions.includes(extension));
}

export const betaLine = "Beta, still being tested: " + browserFormats.filter(({ beta }) => beta).map(({ name }) => name).join(", ") + ".";

export function formatLabel(format: BrowserFormat) {
  return format.name + (format.beta ? " Beta" : "") + " (" + format.extensions.map((extension) => "." + extension).join(", ") + ")";
}
