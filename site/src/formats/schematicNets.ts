// Which pins a sheet joins, by the rules of KiCad: wires meet at their ends, labels also lie on the middle of a wire, and
// the same name is the same net. Places are compared in steps of 0.0001 mm, as in KiCad.
import type { Point } from "./entities.ts";
import type { Item } from "./kicad/kicad.ts";
import type { Pin, Schematic } from "./kicad/schematic.ts";

export type Net = { pins: Pin[]; names: { text: string; of: Item | Pin | string }[] }; // a name is of a label, of a power symbol or of the net itself
export type Nets = { of: Map<Pin, Net>; at: (line: Item) => Net | undefined };

const bus = /\[\d*\.\.\d*\]|(?:^|[^~^_])\{[^{}]*\}/; // A[0..7] or USB{DP DM}, but not ~{RESET}
const steps = ([x, y]: Point): Point => [Math.round(x * 1e4), Math.round(y * 1e4)];
// KiCad allows one step beside the line.
function touches([x, y]: Point, [[ax, ay], [bx, by]]: Point[]) {
  const [dx, dy] = [bx - ax, by - ay], long = dx * dx + dy * dy, along = long && Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / long));
  return Math.hypot(x - ax - along * dx, y - ay - along * dy) <= 1;
}

export function netsOf({ wires, labels, symbols, sheets }: Schematic): Nets {
  const parents = new Map<string, string>();
  function root(key: string) {
    let top = key;
    for (let next; (next = parents.get(top)) !== undefined; ) top = next;
    while (key !== top) [key] = [parents.get(key)!, parents.set(key, top)];
    return top;
  }
  const join = (a: string, b: string) => {
    if (root(a) !== root(b)) parents.set(root(a), root(b));
  };
  const at = (p: Point, kind: string) => kind + steps(p).join();
  const lines = wires.filter(({ kind }) => kind !== "bus entry").map(({ kind, points }) => ({ kind, ends: points.map(steps), at: at(points[0], kind) }));
  for (const { kind, points } of wires) {
    if (kind !== "bus entry") join(at(points[0], kind), at(points[1], kind));
    // An entry brings a wire to a bus, which is no connection. Between two wires it is one.
    else if (!points.some((p) => lines.some((line) => line.kind === "bus" && touches(steps(p), line.ends)))) join(at(points[0], "wire"), at(points[1], "wire"));
  }
  const names: (Net["names"][number] & { key: string })[] = [];
  const name = (key: string, text: string, kind: string, of: Item | Pin) => {
    names.push({ key, text, of });
    join(key, "name " + kind + text);
  };
  for (const label of labels) {
    const { kind, name: text, points: [p] } = label;
    if (kind === "directive_label") continue;
    const line = bus.test(text) ? "bus" : "wire", key = at(p, line), here = steps(p);
    for (const one of lines) if (one.kind === line && touches(here, one.ends)) join(key, one.at);
    name(key, text, line, label);
  }
  const pins: [Pin, string][] = [];
  for (const { pins: all, jumpers } of symbols) {
    for (const pin of all) {
      const key = at(pin.at, "wire");
      if (pin.power) name(key, pin.power, "wire", pin);
      pins.push([pin, key]);
    }
    for (const [first, ...others] of jumpers) for (const pin of others) join(at(first.at, "wire"), at(pin.at, "wire"));
  }
  for (const { pins: all } of sheets) for (const pin of all) pins.push([pin, at(pin.at, bus.test(pin.key) ? "bus" : "wire")]);

  const nets = new Map<string, Net>(), found = new Map<Pin, Net>();
  const netAt = (key: string) => {
    if (!nets.has(root(key))) nets.set(root(key), { pins: [], names: [] });
    return nets.get(root(key))!;
  };
  for (const { key, ...one } of names) netAt(key).names.push(one);
  for (const [pin, key] of pins) {
    netAt(key).pins.push(pin);
    found.set(pin, netAt(key));
  }
  return { of: found, at: ({ kind, points }) => nets.get(root(at(points[0], kind))) };
}
