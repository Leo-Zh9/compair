import { strToU8 } from "fflate";
import { pin, plate, stop } from "../../../scripts/shared-cases.mjs";
import { formats } from "./format.ts";

// A cell with a rectangle for each part, on a layer of its own, in micrometers
function gds(parts, again) {
  const short = (...all) => all.flatMap((n) => [n >> 8 & 255, n & 255]), long = (...all) => all.flatMap((n) => [n >> 24 & 255, n >> 16 & 255, n >> 8 & 255, n & 255]);
  const record = (type, format, ...data) => [...short(data.length + 4), type, format, ...data], name = (text) => [...strToU8(text)];
  const shapes = parts.flatMap(({ name, at: [x, y], size: [w, d] }) => {
    const corners = [[0, 0], [w, 0], [w, d], [0, d]].map(([dx, dy]) => [1000 * (x + dx), 1000 * (y + dy)]);
    if (again) corners.reverse(); // the other way around
    return [...record(8, 0), ...record(0x0d, 2, ...short([plate.name, pin.name, stop.name].indexOf(name) + 1)), ...record(0x0e, 2, 0, 0), ...record(0x10, 3, ...long(...corners.flat(), ...corners[0])), ...record(0x11, 0)];
  });
  const units = [0x3e, 0x41, 0x89, 0x37, 0x4b, 0xc6, 0xa7, 0xf0, 0x39, 0x44, 0xb8, 0x2f, 0xa0, 0x9b, 0x5a, 0x54]; // a thousandth, and a nanometer
  return Uint8Array.from([...record(0, 2, ...short(600)), ...record(1, 2, ...short(...Array(12).fill(1))), ...record(2, 6, ...name("LIB")), ...record(3, 5, ...units),
    ...record(5, 2, ...short(...Array(12).fill(1))), ...record(6, 6, ...name("chip")), ...shapes, ...record(7, 0), ...record(4, 0)]);
}

const areas = {
  moved: [["position_modified", "1 shape on layer 2/0 in chip", "5, 5", "7, 5"]], reshaped: [["property_changed", "1 shape on layer 2/0 in chip", "outline", "4 corners, 3 × 3 µm", "4 corners, 4 × 3 µm"]],
  removed: [["removed", "1 shape on layer 3/0 in chip"]], added: [["added", "1 shape on layer 3/0 in chip"]],
};

export const cases = {
  ...Object.fromEntries(formats[0].extensions.map((type) => [type, [gds, areas, /GDSII/]])),
};
