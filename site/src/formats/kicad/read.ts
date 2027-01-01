import { boards, schematics } from "../boards.ts";
import type { Entry } from "../entries.ts";
import { kicadText } from "../text.ts";
import { board } from "./board.ts";
import { schematic } from "./schematic.ts";

export const entry: Entry = {
  pairs: {
    board: (run) => run(({ bytes }) => board(kicadText(bytes)), (a, b) => boards(a, b)),
    schematic: (run) => run(({ bytes }) => schematic(kicadText(bytes)), schematics),
  },
};
