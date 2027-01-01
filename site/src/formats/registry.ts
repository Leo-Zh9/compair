// Browser import families; only files from the same family can be compared.
type Family = "model" | "robot" | "drawing" | "board" | "schematic" | "eagle board" | "eagle schematic";
type Group = "cad" | "mesh" | "structured";

export type BrowserFormat = {
  name: string;
  extensions: readonly string[];
  family: Family;
  group: Group;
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
  { name: "KiCad board", extensions: ["kicad_pcb"], family: "board", group: "structured" },
  { name: "KiCad schematic", extensions: ["kicad_sch"], family: "schematic", group: "structured" },
  { name: "Eagle board", extensions: ["brd"], family: "eagle board", group: "structured" },
  { name: "Eagle schematic", extensions: ["sch"], family: "eagle schematic", group: "structured" },
];

export const extensions = browserFormats.flatMap((format) => format.extensions);

export function formatForExtension(extension: string) {
  return browserFormats.find((format) => format.extensions.includes(extension));
}

export function formatLabel(format: BrowserFormat) {
  return format.name + " (" + format.extensions.map((extension) => "." + extension).join(", ") + ")";
}
