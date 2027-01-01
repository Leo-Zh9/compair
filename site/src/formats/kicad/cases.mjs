import { footprints, resistors } from "../../../scripts/shared-cases.mjs";

// The plate is the outline of the board. Each part on it is a footprint with one pad.
const board = (parts) => `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6)) (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user)) (net 0 "")
  ${parts.map(({ name, at: [x, y], size: [w, d] }) => name === "plate" ? `(gr_rect (start ${x} ${y}) (end ${x + w} ${y + d}) (stroke (width 0.05) (type solid)) (layer "Edge.Cuts"))`
    : `(footprint "lib:${name}" (layer "F.Cu") (at ${x} ${y}) (property "Reference" "${name}" (at 0 0) (layer "F.SilkS")) (pad "1" smd rect (at 0 0) (size ${w} ${d}) (layers "F.Cu")))`).join("\n")})`;

// A resistor for each part, with its two pins
const sheet = (parts) => `(kicad_sch (version 20230121) (generator eeschema) (uuid 0) (paper "A4") (lib_symbols (symbol "lib:R" (property "Reference" "R" (at 0 0 0)) (property "Value" "R" (at 0 0 0))
  (symbol "R_1_1" ${[1, 2].map((n) => `(pin passive line (at 0 ${n === 1 ? 5 : -5} 0) (length 1) (name "~") (number "${n}"))`).join(" ")}))) ${parts.map(({ name, at: [x, y], size: [w] }) =>
  `(symbol (lib_id "lib:R") (at ${x} ${y} 0) (unit 1) (uuid ${name}) (property "Reference" "${name}" (at ${x} ${y} 0)) (property "Value" "${w}k" (at ${x} ${y} 0)))`).join("\n")})`;

export const cases = {
  kicad_pcb: [board, footprints, /KiCad/], kicad_sch: [sheet, resistors, /KiCad/],
};
