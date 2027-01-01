import { boards, schematics } from "../boards.ts";
import type { Entry } from "../entries.ts";
import { eagleFile, type Layers } from "./eagle.ts";
import { eagleBoard, sameNames } from "./eagleBoard.ts";
import { eagleSchematic, together } from "./eagleSchematic.ts";

export const entry: Entry = {
  pairs: {
    "eagle board": (run) => {
      const names: Layers = new Map(); // of the layers. The old file is read first, so its names are shown.
      return run(({ bytes }) => eagleBoard(eagleFile(bytes, "board"), names), (a, b) => boards(...sameNames(a, b)));
    },
    "eagle schematic": (run) => {
      const names: Layers = new Map();
      return run(({ bytes }) => eagleSchematic(eagleFile(bytes, "schematic"), names), (a, b) => schematics(...together(a, b)));
    },
  },
};
