// The readers that Node.js scripts pass to a comparison. Each one starts only for a file that needs it.
import draco from "draco3d/draco_decoder_nodejs.js";
import occt from "occt-import-js";
import { freshWhenFull } from "../src/formats/model.ts";

export const readers = () => Object.assign(freshWhenFull(occt), { draco: () => draco() });
