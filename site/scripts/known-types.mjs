// The file types that have to be there, by family and in this order. Written by hand, so that a type or a Beta mark
// cannot get lost in its folder. A new type is added here once it is released.
const models = ["step", "stp", "iges", "igs", "brep", "fcstd", "stl", "obj", "ply", "3mf", "glb", "gltf", "dae", "3dm", "ifc"];
const robots = ["urdf", "xacro", "sdf", "xml"];
const drawings = ["dxf", "dwg", "svg", "lbrn2", "lbrn", "gbr", "ger", "gtl", "gbl", "gts", "gbs", "gto", "gbo", "gtp", "gbp", "gko", "gm1", "g1", "g2", "g3", "g4", "drl", "xln"], boards = ["kicad_pcb"], schematics = ["kicad_sch"], eagle = ["brd", "sch"], layouts = ["gds", "gdsii", "gds2"];
export const families = [["model", models], ["robot", robots], ["drawing", drawings], ["board", boards], ["schematic", schematics], ["eagle board", ["brd"]], ["eagle schematic", ["sch"]], ["layout", layouts]];
export const known = [...models, ...robots, ...drawings, ...boards, ...schematics, ...eagle, ...layouts];
export const beta = ["Rhino", "IFC", "AutoCAD DWG", "LightBurn"];
