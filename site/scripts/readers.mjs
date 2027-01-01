// The readers that Node.js scripts pass to a comparison. Each one starts only for a file that needs it.
import draco from "draco3d/draco_decoder_nodejs.js";
import occt from "occt-import-js";
import { freshWhenFull } from "../src/formats/model.ts";
import { dwgReader } from "./dwg-reader.mjs";

export const readers = () => Object.assign(freshWhenFull(occt), {
  draco: () => draco(),
  dwg: dwgReader,
  rhino: async () => (await import("rhino3dm")).default(),
  ifc: async () => ({ api: new (await import("web-ifc")).IfcAPI() }),
});
