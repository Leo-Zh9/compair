// The entry to the reader of a file type. STEP, IGES, BREP, FreeCAD, STL, OBJ, glTF, DAE, Rhino and IFC are read in
// model.ts, URDF in robot.ts, and DXF, DWG, Gerber and drill files in compare.ts.
export * as threeMF from "./3mf/read.ts";
export * as ply from "./ply/read.ts";
export * as sdf from "./sdf/read.ts";
export * as mjcf from "./mjcf/read.ts";
export * as svg from "./svg/read.ts";
export * as lightburn from "./lightburn/read.ts";
export * as kicad from "./kicad/read.ts";
export * as eagle from "./eagle/read.ts";
export * as gds from "./gds/read.ts";
