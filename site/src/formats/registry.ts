// Browser import families; only files from the same family can be compared.
type Family = "model" | "robot" | "drawing" | "board" | "schematic" | "eagle board" | "eagle schematic" | "layout";
type Group = "cad" | "mesh" | "structured";

export type BrowserFormat = {
  name: string;
  extensions: readonly string[];
  family: Family;
  group: Group;
  about: string; // one line for the documentation: what is compared, and what to know first
  beta?: true; // shown as Beta wherever the formats are listed
  unitless?: true; // the file does not say its unit, so the visitor does
};

export const browserFormats: readonly BrowserFormat[] = [
  { name: "STEP", extensions: ["step", "stp"], family: "model", group: "cad", about: "Parts, placement, shape and quantity. The GitHub Action checks STEP pairs exactly." },
  { name: "IGES", extensions: ["iges", "igs"], family: "model", group: "cad", about: "Shape and placement. Names depend on the program that exported it." },
  { name: "Open CASCADE BREP", extensions: ["brep"], family: "model", group: "cad", unitless: true, about: "Shape and placement. The file has no unit, so choose one." },
  { name: "FreeCAD", extensions: ["fcstd"], family: "model", group: "cad", about: "Parts, folders, links and placement, as last saved." },
  { name: "STL", extensions: ["stl"], family: "model", group: "mesh", unitless: true, about: "Surfaces. The file has no unit, so choose one." },
  { name: "Wavefront OBJ", extensions: ["obj"], family: "model", group: "mesh", unitless: true, about: "Surfaces and groups. The file has no unit, so choose one." },
  { name: "PLY", extensions: ["ply"], family: "model", group: "mesh", unitless: true, about: "Surfaces. The file has no unit, so choose one." },
  { name: "3MF", extensions: ["3mf"], family: "model", group: "mesh", about: "Build items, components and units, on all plates. Slicer settings are not compared." },
  { name: "glTF 2.0", extensions: ["glb", "gltf"], family: "model", group: "mesh", about: "Static meshes and placement. Textures and other poses are not compared." },
  { name: "COLLADA", extensions: ["dae"], family: "model", group: "mesh", about: "Static meshes and placement. Textures and other poses are not compared." },
  { name: "Rhino", extensions: ["3dm"], family: "model", group: "mesh", beta: true, about: "Objects, layers and blocks, by the meshes that Rhino saved with them." },
  { name: "IFC", extensions: ["ifc"], family: "model", group: "mesh", beta: true, about: "Building objects with storey, type, shape, placement and properties. Export it from Revit or ArchiCAD." },
  { name: "URDF", extensions: ["urdf"], family: "robot", group: "structured", about: "Links, joints, limits, mass and inertia. Mesh files are not opened." },
  { name: "Expanded Xacro", extensions: ["xacro"], family: "robot", group: "structured", about: "The same as URDF, once it is expanded to one file." },
  { name: "Gazebo SDF", extensions: ["sdf"], family: "robot", group: "structured", about: "The same as URDF, and poses, frames and nested models. Expand includes first." },
  { name: "MuJoCo MJCF", extensions: ["xml"], family: "robot", group: "structured", about: "Bodies, joints, geoms, sites and mass. Expand includes first." },
  { name: "ASCII DXF", extensions: ["dxf"], family: "drawing", group: "structured", about: "Lines, arcs, splines, polylines and blocks in model space. Texts are counted, not compared." },
  { name: "AutoCAD DWG", extensions: ["dwg"], family: "drawing", group: "structured", beta: true, about: "The same as DXF, from AutoCAD 2000 to 2018, up to 20 MB. 3D solids are not read." },
  { name: "SVG", extensions: ["svg"], family: "drawing", group: "structured", about: "Outlines for laser cutting, by layer and color." },
  { name: "LightBurn", extensions: ["lbrn2", "lbrn"], family: "drawing", group: "structured", beta: true, about: "Outlines by cut layer. Speed and power are not compared." },
  { name: "Gerber", extensions: ["gbr", "ger", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gko", "gm1", "g1", "g2", "g3", "g4"], family: "drawing", group: "structured", about: "Pads, tracks and areas of one circuit board layer." },
  { name: "Excellon drill", extensions: ["drl", "xln"], family: "drawing", group: "structured", about: "Place and size of holes and slots." },
  { name: "KiCad board", extensions: ["kicad_pcb"], family: "board", group: "structured", about: "KiCad 5 or later. Footprints, tracks, vias, zones and the outline." },
  { name: "KiCad schematic", extensions: ["kicad_sch"], family: "schematic", group: "structured", about: "KiCad 6 or later, one sheet at a time. Symbols, labels, wires and connected pins." },
  { name: "Eagle board", extensions: ["brd"], family: "eagle board", group: "structured", about: "Eagle 6 or later, and Fusion. Parts, tracks, vias, polygons and the outline." },
  { name: "Eagle schematic", extensions: ["sch"], family: "eagle schematic", group: "structured", about: "Eagle 6 or later, and Fusion, with all sheets. Symbols, labels, wires and connected pins." },
  { name: "GDSII", extensions: ["gds", "gdsii", "gds2"], family: "layout", group: "structured", about: "Shapes, texts and placed cells, for each cell and layer. Save OASIS as GDSII first." },
];

export const extensions = browserFormats.flatMap((format) => format.extensions);

export function formatForExtension(extension: string) {
  return browserFormats.find((format) => format.extensions.includes(extension));
}

export const lacksUnit = (name: string) => !!formatForExtension(name.split(".").at(-1)!.toLowerCase())?.unitless;

export function formatLabel(format: BrowserFormat) {
  return format.name + (format.beta ? " Beta" : "") + " (" + format.extensions.map((extension) => "." + extension).join(", ") + ")";
}
