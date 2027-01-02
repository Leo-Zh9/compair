import { boards, schematics } from "../boards.ts";
import type { Entry } from "../entries.ts";
import { kicadText } from "../text.ts";
import { Unsupported } from "../unsupported.ts";
import { board } from "./board.ts";
import { oldSchematic } from "./oldSchematic.ts";
import { schematic, type Schematic } from "./schematic.ts";

const anySchematic = (text: string) => (/^\ufeff?\s*EESchema\s/.test(text) ? oldSchematic : schematic)(text);
function sameForm(a: Schematic, b: Schematic) {
  if (a.program !== b.program)
    throw new Unsupported("One schematic is from KiCad 5 or older and the other one from KiCad 6 or later. The project was converted, which writes every symbol, label and wire anew, so the two cannot be compared. Open the older one in the newer KiCad, save it, and compare that file.");
  return schematics(a, b);
}

export const entry: Entry = {
  pairs: {
    board: (run) => run(({ bytes }) => board(kicadText(bytes)), (a, b) => boards(a, b)),
    schematic: (run) => run(({ bytes }) => anySchematic(kicadText(bytes)), sameForm),
  },
};
